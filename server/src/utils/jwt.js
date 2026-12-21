import jwt from 'jsonwebtoken';
import { AppError } from './AppError.js';

const JWT_ALGORITHM = 'HS256';
const DEFAULT_EXPIRES_IN = '7d';

const getJwtConfig = () => {
  const secret = (process.env.JWT_SECRET || '').trim();
  const expiresIn = (process.env.JWT_EXPIRES_IN || DEFAULT_EXPIRES_IN).trim();

  if (!secret) {
    throw new AppError('Authentication service is not configured', 500);
  }

  return { secret, expiresIn };
};

export const signAuthToken = (user) => {
  const { secret, expiresIn } = getJwtConfig();

  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
    },
    secret,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn,
    }
  );
};

export const verifyAuthToken = (token) => {
  const { secret } = getJwtConfig();

  try {
    return jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
    });
  } catch (error) {
    if (error.name === 'TokenExpiredError' || error.name === 'JsonWebTokenError' || error.name === 'NotBeforeError') {
      throw new AppError('Invalid or expired token', 401);
    }
    throw error;
  }
};
