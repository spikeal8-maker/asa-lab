import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { testAdminPool } from '../portal/helpers';
import { lockAiPostgresSuite } from './ai-postgres-suite-lock';
import { parsePolzaModels } from '../../apps/api/src/ai-polza-catalog';

it('reserves one paid slot per media order, scopes the 3D source and leases status polls once', async () => {
  const pool = testAdminPool();
  const unlock = await lockAiPostgresSuite(pool);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const account = (
      await db.query(
        "INSERT INTO accounts(email,password_hash,birth_date,country) VALUES($1,'synthetic','1990-01-01','RU') RETURNING id",
        [randomUUID() + '@example.test'],
      )
    ).rows[0].id;
    const owner = (
      await db.query("INSERT INTO principals(kind,account_id) VALUES('account',$1) RETURNING id", [
        account,
      ])
    ).rows[0].id;
    await db.query(
      "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','test','admin')",
      [account],
    );
    const revision = (
      await db.query(
        "UPDATE ai_polza_settings SET enabled=true,api_key_ciphertext='fixture',api_key_iv='iv',api_key_auth_tag='tag',key_fingerprint='finger' RETURNING revision",
      )
    ).rows[0].revision;
    await db.query('UPDATE ai_assistant_config SET paid_operations_per_hour=5');
    await db.query('DELETE FROM ai_paid_operation_quota');
    const models = parsePolzaModels({
      data: ['image', '3d', 'video', 'tts'].map((kind) => ({
        id: 'test/' + kind,
        type: kind,
        architecture: {
          input_modalities: [kind === '3d' ? 'image' : 'text'],
          output_modalities: [kind === 'tts' ? 'audio' : kind],
        },
        parameters:
          kind === '3d'
            ? { image_url: { required: true } }
            : {
                prompt: { required: true },
                ...(kind === 'tts' ? { voice: { values: ['anna', 'alex'] } } : {}),
              },
        endpoints: ['/api/v1/media'],
      })),
    });
    const legacy = models.find((m) => m.kind === 'image')!;
    delete legacy.media!.options;
    await db.query('SET LOCAL ROLE asalab_app');
    const value = async (sql: string, params: unknown[] = []) =>
      (await db.query('SELECT ' + sql + ' AS result', params)).rows[0].result;
    expect(await value("has_table_privilege('asalab_app','ai_polza_media_jobs','SELECT')")).toBe(
      false,
    );
    const thread = await value('ai_chat_create($1)', [owner]);
    const other = await value('ai_chat_create($1)', [owner]);
    await value('ai_polza_catalog_apply($1,$2,$3)', [owner, revision, JSON.stringify(models)]);
    const catalog = await value('ai_polza_catalog_runtime()');
    await value('ai_polza_media_select($1,$2,$3,$4)', [
      owner,
      catalog.version,
      JSON.stringify(models.map((m) => m.id)),
      JSON.stringify(['image', 'video', '3d', 'audio']),
    ]);
    const before = (await value('ai_polza_catalog_runtime()')).version;
    const options = [
      { key: 'image_resolution', label: 'Разрешение', values: ['1K', '2K', '4K', '8K'] },
    ];
    const fill = (v: number, key = 'image_resolution') =>
      value('ai_polza_fill_media_options($1,$2,$3)', [
        v,
        revision,
        JSON.stringify([
          {
            id: legacy.id,
            kind: 'image',
            source: 'prompt',
            options: [{ ...options[0], key }],
            images: true,
          },
        ]),
      ]);
    expect(await fill(before + 1)).toBe(0);
    expect(await fill(before, 'callback_url')).toBe(0);
    expect(await fill(before)).toBe(1);
    const after = await value('ai_polza_catalog_runtime()');
    let version = after.version;
    expect(after.items.find((m: { id: string }) => m.id === legacy.id)).toMatchObject({
      selected: true,
      media: { options, images: true, source: 'prompt' },
    });
    expect(await fill(version)).toBe(0);
    const start = (id: string, kind: string, source: string | null = null, chat = thread) =>
      value('ai_polza_media_begin($1,$2,$3,$4,$5,$6,$7,$8)', [
        owner,
        chat,
        id,
        'polza/test/' + kind,
        source ? '' : 'cat',
        source,
        version,
        revision,
      ]);
    const finish = (id: string, result: object) =>
      value('ai_polza_media_finish($1,$2,$3,$4)', [owner, thread, id, JSON.stringify(result)]);
    const image = randomUUID(),
      mesh = randomUUID(),
      video = randomUUID();
    expect(await start(image, 'image')).toMatchObject({ dispatch: true });
    expect(await start(image, 'image')).toEqual({ dispatch: false });
    await finish(image, { status: 'completed', url: 'https://example.org/cat.png' });
    await db.query('SAVEPOINT wrong_thread');
    await expect(start(mesh, '3d', image, other)).rejects.toThrow('AI_MEDIA_REFERENCE');
    await db.query('ROLLBACK TO SAVEPOINT wrong_thread');
    expect(await start(mesh, '3d', image)).toEqual({
      dispatch: true,
      reference: 'https://example.org/cat.png',
    });
    await finish(mesh, { status: 'processing', remoteId: 'remote-job' });
    await db.query('RESET ROLE');
    await db.query('UPDATE ai_polza_media_jobs SET next_poll=now() WHERE request_id=$1', [mesh]);
    await db.query('SET LOCAL ROLE asalab_app');
    const poll = () => value('ai_polza_media_poll($1,$2,$3,$4)', [owner, thread, mesh, revision]);
    expect(await poll()).toMatchObject({ remoteId: 'remote-job' });
    expect(await poll()).toEqual({});
    await finish(mesh, { status: 'completed', url: 'https://example.org/cat.glb' });
    expect(await start(video, 'video')).toMatchObject({ dispatch: true });
    await finish(video, { status: 'completed', url: 'https://example.org/cat.mp4' });
    const sound = randomUUID();
    const order = (
      id: string,
      key: string,
      settings: object,
      parent: string | null = null,
      chat = thread,
    ) =>
      value('ai_chat_media_begin($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
        owner,
        chat,
        id,
        'polza/test/' + key,
        'corrected',
        null,
        version,
        revision,
        JSON.stringify(settings),
        parent,
      ]);
    await db.query('SAVEPOINT invalid_choice');
    await expect(order(sound, 'tts', { voice: 'other' })).rejects.toThrow('AI_CONFIG_CHANGED');
    await db.query('ROLLBACK TO SAVEPOINT invalid_choice');
    expect(await order(sound, 'tts', { voice: 'anna' })).toMatchObject({ dispatch: true });
    expect(await order(sound, 'tts', { voice: 'anna' })).toEqual({ dispatch: false });
    await db.query('SAVEPOINT duplicate');
    await expect(order(sound, 'tts', { voice: 'alex' })).rejects.toThrow('AI_MEDIA_CONFLICT');
    await db.query('ROLLBACK TO SAVEPOINT duplicate');
    const bytes = Buffer.from('ID3-audio');
    await value('ai_polza_recording_finish($1,$2,$3,$4)', [owner, thread, sound, bytes]);
    const recording = (who: string, chat: string) =>
      value('ai_polza_recording($1,$2,$3)', [who, chat, sound]);
    expect(await recording(owner, thread)).toEqual(bytes);
    expect(await recording(owner, other)).toBeNull();
    expect(await recording(randomUUID(), thread)).toBeNull();
    const edit = randomUUID();
    await db.query('SAVEPOINT invalid_edit');
    await expect(order(edit, 'image', {}, image, other)).rejects.toThrow('AI_MEDIA_REFERENCE');
    await db.query('ROLLBACK TO SAVEPOINT invalid_edit');
    expect(await order(edit, 'image', { image_resolution: '4K' }, image)).toMatchObject({
      dispatch: true,
    });
    await finish(edit, { status: 'completed', url: 'https://example.org/v2.png' });
    const history = await value('ai_polza_media_list($1,$2)', [owner, thread]);
    expect(history).toHaveLength(5);
    expect(history[3]).toMatchObject({ kind: 'audio', settings: { voice: 'anna' } });
    expect(history[4]).toMatchObject({ editId: image });
    expect(await value('ai_polza_media_list($1,$2)', [randomUUID(), thread])).toEqual([]);
    expect(history[3]).not.toHaveProperty('recording');
    const next = { ...models[0], id: 'polza/test/new', upstream: 'test/new', selected: true };
    const discover = (current: number) =>
      value('ai_polza_discover($1,$2,$3)', [
        current,
        revision,
        JSON.stringify([next, { ...legacy, kind: 'other' }]),
      ]);
    expect(await discover(version)).toBe(false);
    await db.query('RESET ROLE');
    await db.query("UPDATE ai_polza_catalog_state SET checked_at=now()-interval '2 days'");
    await db.query('SET LOCAL ROLE asalab_app');
    expect(await discover(version - 1)).toBe(false);
    expect(await discover(version)).toBe(true);
    const refreshed = await value('ai_polza_catalog_runtime()');
    expect(refreshed.items).toContainEqual(
      expect.objectContaining({ id: next.id, selected: false, active: true }),
    );
    expect(refreshed.items).toContainEqual(
      expect.objectContaining({ id: legacy.id, selected: true, active: true, kind: 'image' }),
    );
    expect(refreshed.items.filter((m: { selected: boolean }) => m.selected)).toHaveLength(
      models.length,
    );
    expect(refreshed.mediaKinds).toEqual(after.mediaKinds);
    version = refreshed.version;
    await expect(start(randomUUID(), 'image')).rejects.toThrow('AI_PLATFORM_QUOTA_EXHAUSTED');
  } finally {
    await db.query('ROLLBACK');
    db.release();
    await unlock();
    await pool.end();
  }
}, 60000);
