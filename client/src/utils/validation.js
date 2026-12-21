const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 50;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;

const textEncoder = new TextEncoder();

export const getUtf8ByteLength = (value) => textEncoder.encode(value).length;

export const normalizeEmail = (email) => email.trim().toLowerCase();

export const getUserInitials = (name) => {
  if (typeof name !== 'string') {
    return 'KL';
  }

  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return 'KL';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const validateSignupForm = ({ name = '', email = '', password = '', confirmPassword = '' }) => {
  const errors = {};
  const trimmedName = name.trim();
  const normalizedEmail = normalizeEmail(email);

  if (!trimmedName) {
    errors.name = 'Full name is required.';
  } else if (trimmedName.length < MIN_NAME_LENGTH || trimmedName.length > MAX_NAME_LENGTH) {
    errors.name = `Full name must be between ${MIN_NAME_LENGTH} and ${MAX_NAME_LENGTH} characters.`;
  }

  if (!normalizedEmail) {
    errors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(normalizedEmail)) {
    errors.email = 'Please enter a valid email address.';
  }

  if (!password) {
    errors.password = 'Password is required.';
  } else if (password.length < MIN_PASSWORD_LENGTH) {
    errors.password = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  } else if (getUtf8ByteLength(password) > MAX_PASSWORD_BYTES) {
    errors.password = `Password must not exceed ${MAX_PASSWORD_BYTES} bytes.`;
  }

  if (!confirmPassword) {
    errors.confirmPassword = 'Please confirm your password.';
  } else if (confirmPassword !== password) {
    errors.confirmPassword = 'Passwords do not match.';
  }

  return {
    errors,
    isValid: Object.keys(errors).length === 0,
    payload: {
      name: trimmedName,
      email: normalizedEmail,
      password,
    },
  };
};

export const validateLoginForm = ({ email = '', password = '' }) => {
  const errors = {};
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedEmail) {
    errors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(normalizedEmail)) {
    errors.email = 'Please enter a valid email address.';
  }

  if (!password) {
    errors.password = 'Password is required.';
  }

  return {
    errors,
    isValid: Object.keys(errors).length === 0,
    payload: {
      email: normalizedEmail,
      password,
    },
  };
};
