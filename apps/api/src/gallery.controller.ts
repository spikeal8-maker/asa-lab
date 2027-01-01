import { sendMaterial } from './learning-media-objects.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpException,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { AccountDirectoryPort, ActiveContextUseCase } from '@asa-lab/identity';
import { hashSessionToken } from '@asa-lab/identity';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { checkBodyShape } from './validation.js';
import { cataloguePreview, type CataloguePreviewRow } from './course-preview.js';
import { isLearningTaskFileContentType } from './learning-file-transport.js';
import { sendTaskImage } from './learning-task-image.js';
import { throwPublicationError } from './public-projects.errors.js';

/** Compatibility routes for explicit Public Projects. SQL applies the same
 * current policy and frozen publication projection as the anonymous API. */

const STUDENT_SESSION_COOKIE = 'asa_student_session';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function error(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

interface ReadingRow {
  last_lesson_id: string | null;
  read_lesson_ids: string[];
}

interface KnowledgeRow extends CataloguePreviewRow, ReadingRow {
  cover?: string | null;
  author_name: string;
  is_author: boolean;
  enrollment_open: boolean;
  age_band: string | null;
  latest_id: string;
  latest_number: number;
  enrolled: boolean;
  readable_ids: string[];
}

interface GalleryRow {
  project_id: string;
  title: string;
  module_key: string;
  author_label: string;
  published_at: Date | string;
  snapshot_revision: number;
  editors_choice: boolean;
  like_count: number | string;
  wow_count: number | string;
  viewer_liked: boolean;
  viewer_wowed: boolean;
  viewer_may_remove: boolean;
}

@Controller('api/gallery')
export class GalleryController {
  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly activeContext: ActiveContextUseCase,
    @Inject(TOKENS.accountDirectory) private readonly accounts: AccountDirectoryPort,
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
  ) {}

  private requirePool(): pg.Pool {
    if (!this.pool) {
      throw new HttpException(error('database_unavailable', 'database is not configured'), 503);
    }
    return this.pool;
  }

  /**
   * Anyone signed in, including a child on a class seat.
   *
   * Seeing the gallery is the point of it, and a class seat is how most of the
   * children on this platform are signed in — so this accepts either kind of
   * session and answers with the principal behind it, which is the only thing
   * the gallery deals in. What a seat cannot do is publish, and that is decided
   * where it belongs: at the publish endpoint.
   */
  private async requireViewer(
    request: FastifyRequest,
  ): Promise<{ principalId: string; accountId: string | null; isSeat: boolean }> {
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (context) {
      return { principalId: context.principalId, accountId: context.accountId, isSeat: false };
    }
    const token = request.cookies[STUDENT_SESSION_COOKIE];
    if (token) {
      const session = await this.requirePool().query(
        `SELECT seat_id FROM classroom_student_session_context($1)`,
        [hashSessionToken(token)],
      );
      const seatId = (session.rows[0] as { seat_id: string } | undefined)?.seat_id ?? null;
      if (seatId) {
        // Through a function, not a read of `principals`: the runtime role has
        // no business being able to page through every identity on the platform.
        const principal = await this.requirePool().query(`SELECT principal_for_seat($1) AS id`, [
          seatId,
        ]);
        const principalId = (principal.rows[0] as { id: string | null } | undefined)?.id ?? null;
        if (principalId) return { principalId, accountId: null, isSeat: true };
      }
    }
    throw new HttpException(error('unauthorized', 'no active session'), 401);
  }

  private requireUuid(value: string, label: string): void {
    if (!UUID_PATTERN.test(value)) {
      throw new HttpException(error('validation_error', `${label} is invalid`), 400);
    }
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Req() request: FastifyRequest,
    @Query('sort') sort: string | undefined,
    @Query('module') moduleKey: string | undefined,
    @Query('offset') offset: string | undefined,
    @Query('limit') limit?: string,
  ) {
    const viewer = await this.requireViewer(request);
    const order = sort === 'popular' ? 'popular' : 'recent';
    const key = moduleKey && /^[a-z0-9-]{1,64}$/.test(moduleKey) ? moduleKey : null;
    const skip = Number.parseInt(offset ?? '0', 10);
    const result = await this.requirePool().query(
      `SELECT project_id, title, module_key, author_label, published_at, snapshot_revision,
              editors_choice, like_count, wow_count, viewer_liked, viewer_wowed, viewer_may_remove
         FROM gallery_list($1, $2, $3, $4, $5)`,
      [viewer.principalId, order, key, limit === '10' ? 10 : 24, Number.isFinite(skip) ? skip : 0],
    );
    return {
      items: (result.rows as GalleryRow[]).map((row) => ({
        projectId: row.project_id,
        title: row.title,
        moduleKey: row.module_key,
        authorLabel: row.author_label,
        publishedAt: iso(row.published_at),
        snapshotRevision: Number(row.snapshot_revision),
        editorsChoice: row.editors_choice === true,
        likeCount: Number(row.like_count),
        wowCount: Number(row.wow_count),
        viewerLiked: row.viewer_liked === true,
        viewerWowed: row.viewer_wowed === true,
        viewerMayRemove: row.viewer_may_remove === true,
      })),
    };
  }

  /** The public shelf is deliberately narrower than the teacher sharing catalogue.
   * School/shared/private entries never reach this API, even for their teachers.
   * Reuse existing visibility functions without changing grants or RLS. */
  @Get('knowledge')
  @Header('Cache-Control', 'private, no-store')
  async knowledge(
    @Req() request: FastifyRequest,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    const viewer = await this.requireViewer(request);
    const skip = offset && /^\d{1,6}$/.test(offset) ? Number(offset) : 0;
    const take = limit === '10' ? 10 : 24;
    const result = await this.requirePool().query(
      `SELECT id, title, summary, author_name, created_at, item_count, is_author, enrollment_open, knowledge_pick(id) AS featured,
              knowledge_course_cover(id, $1) AS cover
         FROM knowledge_catalogue($1, NULL)
        ORDER BY featured DESC, created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [viewer.principalId, take + 1, skip],
    );
    const rows = result.rows as Array<{
      id: string;
      title: string;
      summary: string | null;
      author_name: string;
      created_at: Date | string;
      item_count: number | string;
      is_author: boolean;
      enrollment_open: boolean;
      featured?: boolean;
      cover?: string | null;
    }>;
    return {
      items: rows.slice(0, take).map((row) => ({
        id: row.id,
        title: row.title,
        summary: row.summary,
        authorName: row.author_name,
        publishedAt: iso(row.created_at),
        lessonCount: Number(row.item_count),
        isAuthor: row.is_author,
        enrollmentOpen: row.enrollment_open,
        ...(row.featured ? { featured: true } : {}),
        ...(row.cover ? { cover: row.cover } : {}),
      })),
      nextOffset: rows.length > take ? skip + take : null,
    };
  }

  @Get('knowledge/:courseId')
  @Header('Cache-Control', 'private, no-store')
  async knowledgeCourse(
    @Req() request: FastifyRequest,
    @Param('courseId') courseId: string,
    @Query('review') review?: string,
  ) {
    const viewer = await this.requireViewer(request);
    this.requireUuid(courseId, 'course');
    // Visibility and published version are read in one SQL snapshot. Hiding a
    // course revokes this direct URL too; no preview is served from client cache.
    const result = await this.requirePool().query(
      review === '1' &&
        !viewer.isSeat &&
        !Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)
        ? "SELECT 'Предпросмотр' AS author_name,false AS is_author,false AS enrollment_open,preview.* FROM knowledge_inspect($1,$2) preview"
        : `SELECT entry.author_name,entry.is_author,entry.enrollment_open,knowledge_course_cover(entry.id,$2) AS cover,preview.*
         FROM knowledge_catalogue($2,$1) entry
         CROSS JOIN LATERAL knowledge_course(entry.id,$2) preview`,
      [courseId, viewer.principalId],
    );
    const row = result.rows[0] as KnowledgeRow | undefined;
    if (!row)
      throw new HttpException(
        error('not_available', 'Курс не опубликован или больше недоступен.'),
        404,
      );
    const preview = cataloguePreview(row, courseId);
    // The teacher catalogue endpoint requires educator rights. Public readers
    // use a separately authorised URL bound to the visible edition and pin.
    const readerUrl = (url: string) =>
      url.replace('/api/catalogue/courses/', '/api/gallery/knowledge/') +
      (review === '1' &&
      !viewer.isSeat &&
      !Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)
        ? '?review=1'
        : '');
    for (const pin of Object.values(preview.pinnedItems ?? {})) {
      if (pin.sampleImage) pin.sampleImage = readerUrl(pin.sampleImage);
      for (const block of pin.blocks) {
        if ('src' in block && typeof block.src === 'string') block.src = readerUrl(block.src);
      }
    }
    return {
      ...preview,
      ...(row.cover ? { cover: row.cover } : {}),
      authorName: row.author_name,
      ageBand: row.age_band,
      study: {
        isAuthor: row.is_author,
        enrollmentOpen: row.enrollment_open,
        canEnroll:
          !viewer.isSeat &&
          !!viewer.accountId &&
          !row.is_author &&
          (row.enrollment_open || row.enrolled),
        latestId: row.latest_id,
        latestNumber: row.latest_number,
        readableIds: row.readable_ids,
        enrolled: row.enrolled,
        lastLessonId: row.last_lesson_id,
        readLessonIds: row.read_lesson_ids,
      },
    };
  }

  @Get('knowledge/:courseId/versions/:versionId/pins/:pinId/:role/:contentHash')
  async knowledgeMedia(
    @Req() request: FastifyRequest,
    @Res({ passthrough: false }) reply: FastifyReply,
    @Param('courseId') courseId: string,
    @Param('versionId') versionId: string,
    @Param('pinId') pinId: string,
    @Param('role') role: string,
    @Param('contentHash') contentHash: string,
    @Query('review') review?: string,
  ): Promise<void> {
    const viewer = await this.requireViewer(request);
    for (const id of [courseId, versionId, pinId]) this.requireUuid(id, 'media source');
    if (!['image', 'sample', 'file'].includes(role) || !/^[0-9a-f]{64}$/.test(contentHash)) {
      throw new HttpException(error('validation_error', 'Неверная ссылка на материал.'), 400);
    }
    const result = await this.requirePool().query(
      review === '1' &&
        !viewer.isSeat &&
        !Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)
        ? 'SELECT * FROM knowledge_inspect_media($1,$2,$3,$4,$5,$6)'
        : 'SELECT * FROM knowledge_media($1,$2,$3,$4,$5,$6)',
      [
        courseId,
        viewer.principalId,
        versionId,
        pinId,
        role === 'image' ? 'task-image' : role === 'file' ? 'task-file' : 'sample',
        contentHash,
      ],
    );
    const row = result.rows[0] as
      { media_bytes: Buffer; content_type: string; content_hash: string } | undefined;
    if (
      !row ||
      row.content_hash !== contentHash ||
      (role === 'file'
        ? !isLearningTaskFileContentType(row.content_type)
        : !['image/png', 'image/jpeg', 'image/webp'].includes(row.content_type))
    ) {
      throw new HttpException(error('media_not_found', 'Материал недоступен.'), 404);
    }
    if (role !== 'file')
      return sendTaskImage(request, reply, row.media_bytes, row.content_type, contentHash);
    reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff');
    if (!['video/mp4', 'audio/mpeg', 'audio/wav'].includes(row.content_type)) {
      reply.header('content-disposition', 'attachment');
    }
    return sendMaterial(request, reply, row.media_bytes, row.content_type, contentHash);
  }

  private async requireReader(request: FastifyRequest) {
    const viewer = await this.requireViewer(request);
    if (!viewer.accountId || viewer.isSeat) {
      throw new HttpException(
        error('account_required', 'Для записи на курс войдите в личный аккаунт.'),
        403,
      );
    }
    return viewer;
  }

  @Get('self-study')
  @Header('Cache-Control', 'private, no-store')
  async selfStudy(@Req() request: FastifyRequest) {
    const viewer = await this.requireReader(request);
    const result = await this.requirePool().query<{
      course_id: string;
      version_number: number;
      title: string;
      last_title: string | null;
      read_count: number;
      material_count: number;
      updated_at: Date | string;
    }>('SELECT * FROM knowledge_list($1,$2)', [viewer.principalId, viewer.accountId]);
    return {
      items: result.rows.map((row) => ({
        courseId: row.course_id,
        title: row.title,
        versionNumber: row.version_number,
        lastTitle: row.last_title,
        readCount: row.read_count,
        materialCount: row.material_count,
        updatedAt: iso(row.updated_at),
      })),
    };
  }

  @Post('self-study/:courseId')
  async startStudy(
    @Req() request: FastifyRequest,
    @Param('courseId') courseId: string,
    @Body() rawBody: unknown,
  ) {
    return this.saveReading(request, courseId, null, rawBody);
  }

  @Put('self-study/:courseId/lessons/:lessonId')
  async readLesson(
    @Req() request: FastifyRequest,
    @Param('courseId') courseId: string,
    @Param('lessonId') lessonId: string,
    @Body() rawBody: unknown,
  ) {
    return this.saveReading(request, courseId, lessonId, rawBody);
  }

  private async saveReading(
    request: FastifyRequest,
    courseId: string,
    lessonId: string | null,
    rawBody: unknown,
  ) {
    const viewer = await this.requireReader(request);
    this.requireUuid(courseId, 'course');
    if (lessonId !== null) this.requireUuid(lessonId, 'lesson');
    const shape = checkBodyShape(rawBody, ['versionId', lessonId === null ? 'switchFrom' : 'read']);
    const versionId = shape.ok ? shape.body['versionId'] : null;
    const switchFrom = shape.ok ? shape.body['switchFrom'] : undefined;
    const read = shape.ok && lessonId !== null ? shape.body['read'] : false;
    if (
      typeof versionId !== 'string' ||
      typeof read !== 'boolean' ||
      (switchFrom !== undefined && typeof switchFrom !== 'string')
    ) {
      throw new HttpException(error('validation_error', 'Проверьте данные прохождения.'), 400);
    }
    this.requireUuid(versionId, 'version');
    if (switchFrom !== undefined) this.requireUuid(switchFrom, 'previous version');
    const result = await this.requirePool().query<ReadingRow>(
      'SELECT * FROM knowledge_save($1,$2,$3,$4,$5,$6,$7)',
      [
        viewer.principalId,
        viewer.accountId,
        courseId,
        versionId,
        lessonId,
        read,
        switchFrom ?? null,
      ],
    );
    const row = result.rows[0];
    if (!row)
      throw new HttpException(
        error('study_conflict', 'Курс недоступен или изменилась версия. Обновите страницу.'),
        409,
      );
    return { lastLessonId: row.last_lesson_id, readLessonIds: row.read_lesson_ids };
  }

  /**
   * Which of my own projects are on the wall.
   *
   * One request rather than one per card: the projects page needs to label a
   * menu item on every row, and a page of twenty cards should not make twenty
   * round trips to find out.
   */
  @Get('mine')
  async mine(@Req() request: FastifyRequest) {
    const viewer = await this.requireViewer(request);
    const result = await this.requirePool().query(
      `SELECT legacy.project_id FROM project_publications legacy
        WHERE (legacy.owner_principal_id = $1 OR legacy.published_by_principal_id = $1)
          AND EXISTS (
            SELECT 1 FROM public.gallery_state($1, legacy.project_id)
          )`,
      [viewer.principalId],
    );
    return { projectIds: (result.rows as Array<{ project_id: string }>).map((r) => r.project_id) };
  }

  /** The picture. Published work only — this is the one cross-tenant read. */
  @Get(':projectId/image')
  async image(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Res({ passthrough: false }) reply: FastifyReply,
  ) {
    reply.header('cache-control', 'no-store');
    await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    const result = await this.requirePool().query(
      `SELECT image, content_type FROM gallery_snapshot($1)`,
      [projectId],
    );
    const row = result.rows[0] as { image: Buffer; content_type: string } | undefined;
    if (!row) throw new HttpException(error('not_published', 'Работа не опубликована.'), 404);
    return (
      reply
        .header('content-type', row.content_type)
        // These bytes were drawn by one learner and are shown to every school
        // on the platform, so they are declared inert as firmly as possible.
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('cross-origin-resource-policy', 'same-origin')
        .header('cache-control', 'no-store')
        .send(row.image)
    );
  }

  /** Retired detail route. Public detail is addressed by publication identity. */
  @Get(':projectId/work')
  @Header('Cache-Control', 'no-store')
  async work(@Req() request: FastifyRequest, @Param('projectId') projectId: string) {
    await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    throw new HttpException(error('not_available', 'Публикация недоступна.'), 404);
  }

  /** The legacy copy command stays closed until exact-revision copy is available. */
  @Post(':projectId/copy')
  async copy(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
  ) {
    // A selected StudentSeat cannot create Account personal work by carrying
    // another cookie. Public viewing and Account-only copy keep their own ACL.
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)) {
      throw new HttpException(
        error(
          'account_context_required',
          'Копирование в личные проекты доступно после выхода из ученического режима.',
        ),
        403,
      );
    }
    const viewer = await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    const shape = checkBodyShape(rawBody ?? {}, ['title']);
    const title = shape.ok ? (shape.body['title'] ?? null) : null;
    if (title !== null && (typeof title !== 'string' || title.length > 255)) {
      throw new HttpException(error('validation_error', 'Слишком длинное название.'), 400);
    }
    const result = await this.requirePool().query(
      `SELECT gallery_copy_to_projects($1, $2, $3) AS project_id`,
      [viewer.principalId, projectId, title],
    );
    const created = (result.rows[0] as { project_id: string | null } | undefined)?.project_id;
    if (!created) {
      throw new HttpException(
        error('copy_failed', 'Не удалось взять работу. Свою работу копировать не нужно.'),
        400,
      );
    }
    return { projectId: created };
  }

  /** Whether this project is on the wall, for the button on its own card. */
  @Get(':projectId/state')
  @Header('Cache-Control', 'no-store')
  async state(@Req() request: FastifyRequest, @Param('projectId') projectId: string) {
    const viewer = await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    const result = await this.requirePool().query(
      `SELECT published, visibility, published_at, like_count, wow_count
         FROM gallery_state($1, $2)`,
      [viewer.principalId, projectId],
    );
    const row = result.rows[0] as
      | {
          published: boolean;
          visibility: 'link' | 'public';
          published_at: Date | string;
          like_count: number;
          wow_count: number;
        }
      | undefined;
    if (!row) return { published: false as const };
    return {
      published: true as const,
      visibility: row.visibility,
      publishedAt: iso(row.published_at),
      likeCount: Number(row.like_count),
      wowCount: Number(row.wow_count),
    };
  }

  /** Explicit publication requires the Account owner of a personal Project.
   * The SQL command also enforces this rule for callers outside this controller. */
  @Post(':projectId')
  async publish(@Req() request: FastifyRequest, @Param('projectId') projectId: string) {
    const viewer = await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    if (viewer.isSeat) {
      throw new HttpException(
        error('teacher_shares', 'Работу в галерею отправляет преподаватель.'),
        403,
      );
    }
    let result: pg.QueryResult;
    try {
      result = await this.requirePool().query(`SELECT gallery_publish($1, $2) AS ok`, [
        viewer.principalId,
        projectId,
      ]);
    } catch (cause) {
      if (
        typeof cause === 'object' &&
        cause !== null &&
        'code' in cause &&
        cause.code === 'P5S01'
      ) {
        throw new HttpException(
          error('classroom_safe_mode', 'Безопасный режим запрещает публикацию этой работы.'),
          403,
        );
      }
      if (
        typeof cause === 'object' &&
        cause !== null &&
        'code' in cause &&
        cause.code === 'P5L01'
      ) {
        throw new HttpException(
          error('learning_work_protected', 'Эту учебную работу нельзя публиковать в Сообществе.'),
          403,
        );
      }
      throwPublicationError(cause);
    }
    if ((result.rows[0] as { ok: boolean } | undefined)?.ok !== true) {
      throw new HttpException(
        error(
          'publish_failed',
          'Не удалось опубликовать. Откройте работу и дайте ей сохранить картинку.',
        ),
        400,
      );
    }
    return { published: true as const };
  }

  @Delete(':projectId')
  async unpublish(@Req() request: FastifyRequest, @Param('projectId') projectId: string) {
    const viewer = await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    const result = await this.requirePool().query(`SELECT gallery_unpublish($1, $2) AS ok`, [
      viewer.principalId,
      projectId,
    ]);
    if ((result.rows[0] as { ok: boolean } | undefined)?.ok !== true) {
      throw new HttpException(error('not_published', 'Работа не найдена в галерее.'), 404);
    }
    return { published: false as const };
  }

  /** «Нравится» and «ого». One of each per person, and never on your own work. */
  @Put(':projectId/reaction')
  async react(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
  ) {
    const viewer = await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    const shape = checkBodyShape(rawBody, ['kind', 'on']);
    const kind = shape.ok ? shape.body['kind'] : null;
    const on = shape.ok ? shape.body['on'] : null;
    if ((kind !== 'like' && kind !== 'wow') || typeof on !== 'boolean') {
      throw new HttpException(error('validation_error', 'Неизвестная реакция.'), 400);
    }
    const result = await this.requirePool().query(`SELECT gallery_react($1, $2, $3, $4) AS ok`, [
      viewer.principalId,
      projectId,
      kind,
      on,
    ]);
    if ((result.rows[0] as { ok: boolean } | undefined)?.ok !== true) {
      throw new HttpException(error('reaction_failed', 'Не удалось поставить реакцию.'), 400);
    }
    return { ok: true as const };
  }

  /** «Выбор редакции» — awarded by a teacher, not felt by a crowd. */
  @Put(':projectId/editors-choice')
  async editorsChoice(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
  ) {
    const viewer = await this.requireViewer(request);
    this.requireUuid(projectId, 'project');
    const capabilities = viewer.accountId ? await this.accounts.capabilities(viewer.accountId) : [];
    const educator = capabilities.find((entry) => entry.capability === 'educator');
    if (!educator || (educator.state !== 'verified' && educator.state !== 'provisional')) {
      throw new HttpException(
        error('educator_required', '«Выбор редакции» ставит преподаватель.'),
        403,
      );
    }
    const shape = checkBodyShape(rawBody, ['on']);
    const on = shape.ok ? shape.body['on'] : null;
    if (typeof on !== 'boolean') {
      throw new HttpException(error('validation_error', 'on must be boolean'), 400);
    }
    const result = await this.requirePool().query(
      `SELECT gallery_editors_choice($1, $2, $3) AS ok`,
      [viewer.principalId, projectId, on],
    );
    if ((result.rows[0] as { ok: boolean } | undefined)?.ok !== true) {
      throw new HttpException(error('not_published', 'Работа не найдена в галерее.'), 404);
    }
    return { ok: true as const };
  }
}
