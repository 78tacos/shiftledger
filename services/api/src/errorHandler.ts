import type { FastifyReply, FastifyRequest } from 'fastify';

type ErrorLike = {
  code?: string;
  constraint?: string;
  statusCode?: number;
  message?: string;
};

const SHIFT_CLOCK_OUT_CONSTRAINTS = new Set(['shifts_check1', 'shifts_clock_out_check']);

export function apiErrorHandler(err: unknown, request: FastifyRequest, reply: FastifyReply) {
  const asRecord: ErrorLike = err && typeof err === 'object' ? (err as ErrorLike) : {};

  if (asRecord.code === '23514') {
    request.log.warn({ err }, 'check constraint');
    if (asRecord.constraint && SHIFT_CLOCK_OUT_CONSTRAINTS.has(asRecord.constraint)) {
      return reply.code(409).send({
        error:
          'That clock time is invalid (out must be after in). If this is a seed shift, clock-in was later than now — refresh the demo data.',
      });
    }
    return reply.code(409).send({ error: 'Constraint violation' });
  }

  const rawStatus = typeof asRecord.statusCode === 'number' ? asRecord.statusCode : 500;
  const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;

  if (status >= 500) {
    request.log.error({ err }, 'request failed');
    return reply.code(status).send({ error: 'Internal Server Error' });
  }

  request.log.warn({ err }, 'client request failed');
  const message =
    typeof asRecord.message === 'string' && asRecord.message.length > 0
      ? asRecord.message
      : 'Bad Request';
  return reply.code(status).send({ error: message });
}
