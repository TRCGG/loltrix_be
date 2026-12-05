import { SystemError } from '../../types/error.js';

export const isRiotAccountMissing = (error: unknown) =>
  error instanceof SystemError &&
  (error.code === 'riot_upstream_404' || error.code === 'riot_upstream_400');

export const isRiotKeyBlocked = (error: unknown) =>
  error instanceof SystemError &&
  ['riot_upstream_429', 'riot_upstream_401', 'riot_upstream_403'].includes(error.code ?? '');
