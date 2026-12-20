import type { FastifyInstance, FastifyRequest } from 'fastify';

export const CAD_DRAFT_MEDIA_TYPE = 'application/vnd.asa.cad-draft+json';
export const CAD_PROJECT_MEDIA_TYPE = 'application/vnd.asa.cad-project+json';
export const CAD_DRAFT_BODY_LIMIT = 8 * 1024 * 1024;
const cadRequests = new WeakSet<FastifyRequest>();

export function isCadDraftTransport(request: FastifyRequest): boolean {
  return cadRequests.has(request);
}

/** Only CAD draft saves and creation from a CAD document may carry 8 MiB.
 * Keep Fastify's 1 MiB limit for ordinary JSON and its normal protections. */
export function registerCadDraftTransport(fastify: FastifyInstance): void {
  const parse = fastify.getDefaultJsonParser('error', 'error');
  fastify.addContentTypeParser(
    CAD_PROJECT_MEDIA_TYPE,
    { parseAs: 'string', bodyLimit: CAD_DRAFT_BODY_LIMIT },
    (request, body: string, done) => {
      if (request.method !== 'POST' || request.routeOptions.url !== '/api/projects') {
        done(Object.assign(new Error('Unsupported CAD project route'), { statusCode: 415 }));
        return;
      }
      parse(request, body, (error, value) => {
        if (error) return done(error);
        if (value?.module !== 'cad' || !value.cadDocument) {
          done(Object.assign(new Error('Expected CAD project document'), { statusCode: 400 }));
          return;
        }
        done(null, value);
      });
    },
  );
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
