import type { FastifyInstance, FastifyRequest } from 'fastify';

export const CAD_DRAFT_MEDIA_TYPE = 'application/vnd.asa.cad-draft+json';
export const CAD_DRAFT_BODY_LIMIT = 8 * 1024 * 1024;
const cadRequests = new WeakSet<FastifyRequest>();

export function isCadDraftTransport(request: FastifyRequest): boolean {
  return cadRequests.has(request);
}

/** Only the draft writer accepts a larger JSON envelope. Fastify keeps its
 * ordinary 1 MiB limit for application/json and its normal JSON protections.
 * Project Core separately checks the authorized project's actual module. */
export function registerCadDraftTransport(fastify: FastifyInstance): void {
  const parse = fastify.getDefaultJsonParser('error', 'error');
  fastify.addContentTypeParser(
    CAD_DRAFT_MEDIA_TYPE,
    { parseAs: 'string', bodyLimit: CAD_DRAFT_BODY_LIMIT },
    (request, body: string, done) => {
      if (
        request.method !== 'PUT' ||
        request.routeOptions.url !== '/api/projects/:projectId/draft'
      ) {
        done(Object.assign(new Error('Unsupported CAD draft route'), { statusCode: 415 }));
        return;
      }
      cadRequests.add(request);
      parse(request, body, done);
    },
  );
}
