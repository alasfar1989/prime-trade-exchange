import type { Request, Response, NextFunction } from 'express';

export function errorHandler(err: Error, _req: Request, res: Response, _next: NextFunction) {
  console.error('Error:', err.message);

  if (err.message.includes('Missing required environment')) {
    res.status(500).json({ error: 'Server configuration error', detail: err.message });
    return;
  }

  // An upstream (Amazon/axios) 401 must not reach the browser as a 401: the
  // frontend treats 401 as "login expired" and logs the user out. Report any
  // upstream failure as 502 Bad Gateway instead.
  const status = (err as any).isAxiosError ? 502 : (err as any).status || 500;
  res.status(status).json({
    error: err.message || 'Internal server error',
  });
}
