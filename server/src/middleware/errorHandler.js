// Express identifies error-handling middleware by its 4-argument signature
export const errorHandler = (err, _req, res, _next) => {
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON payload' });
    return;
  }

  if (err?.code === 11000) {
    res.status(409).json({ error: 'Resource already exists' });
    return;
  }

  if (err?.name === 'ValidationError') {
    const firstMessage = Object.values(err.errors || {})[0]?.message || 'Invalid input';
    res.status(400).json({ error: firstMessage });
    return;
  }

  const statusCode =
    Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
      ? err.statusCode
      : 500;

  if (statusCode >= 500) {
    console.error('[Server Error]', err?.message || 'Unexpected error');
  }

  const message =
    statusCode < 500 && err?.message ? err.message : 'Internal server error';

  res.status(statusCode).json({ error: message });
};
