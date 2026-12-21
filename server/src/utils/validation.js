import { AppError } from './AppError.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_NAME_LENGTH = 2;
export const MAX_NAME_LENGTH = 50;
export const MIN_PASSWORD_LENGTH = 8;
// bcrypt silently truncates inputs longer than 72 UTF-8 bytes
export const MAX_PASSWORD_BYTES = 72;

export const normalizeEmail = (email) => email.trim().toLowerCase();

export const validateSignupInput = (input) => {
  const { name, email, password } = input && typeof input === 'object' ? input : {};
  if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    throw new AppError('Name, email, and password are required', 400);
  }

  const trimmedName = name.trim();
  const normalizedEmail = normalizeEmail(email);

  if (trimmedName.length < MIN_NAME_LENGTH || trimmedName.length > MAX_NAME_LENGTH) {
    throw new AppError(
      `Name must be between ${MIN_NAME_LENGTH} and ${MAX_NAME_LENGTH} characters`,
      400
    );
  }

  if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
    throw new AppError('Please provide a valid email address', 400);
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`, 400);
  }

  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new AppError(`Password must not exceed ${MAX_PASSWORD_BYTES} bytes`, 400);
  }

  return {
    name: trimmedName,
    email: normalizedEmail,
    password,
  };
};

export const validateLoginInput = (input) => {
  const { email, password } = input && typeof input === 'object' ? input : {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    throw new AppError('Email and password are required', 400);
  }

  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail) || !password) {
    throw new AppError('Email and password are required', 400);
  }

  return {
    email: normalizedEmail,
    password,
  };
};
