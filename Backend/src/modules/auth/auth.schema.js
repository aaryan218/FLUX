'use strict';

const { z } = require('zod');

const usernameRegex = /^[a-zA-Z0-9_]{3,30}$/;

const registerSchema = z.object({
  email: z.string().trim().email('Valid email is required').toLowerCase(),
  username: z
    .string()
    .trim()
    .regex(usernameRegex, 'Username must be 3-30 characters (letters, numbers, underscores)'),
  displayName: z.string().trim().min(2).max(100),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128)
    .regex(/[A-Za-z]/, 'Password must include a letter')
    .regex(/[0-9]/, 'Password must include a number'),
  role: z.enum(['player', 'organizer', 'org_owner']).default('player'),
  ageConfirmed: z.literal(true, {
    errorMap: () => ({ message: 'You must confirm you meet the minimum age requirement' }),
  }),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(3, 'Email or username is required'),
  password: z.string().min(1, 'Password is required'),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(32, 'Valid refresh token is required'),
});

const logoutSchema = z.object({
  refreshToken: z.string().optional(),
  allSessions: z.boolean().optional().default(false),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128)
    .regex(/[A-Za-z]/, 'Password must include a letter')
    .regex(/[0-9]/, 'Password must include a number'),
});

const sendOtpSchema = z.object({
  target: z.string().trim().min(4).max(255),
  channel: z.enum(['email', 'phone']),
  purpose: z.enum(['login', 'register', 'verify_contact']).default('login'),
});

const verifyOtpSchema = z.object({
  target: z.string().trim().min(4).max(255),
  channel: z.enum(['email', 'phone']),
  code: z.string().trim().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
  purpose: z.enum(['login', 'register', 'verify_contact']).default('login'),
  username: z.string().trim().regex(usernameRegex).optional(),
  displayName: z.string().trim().min(2).max(100).optional(),
  ageConfirmed: z.boolean().optional(),
});

const googleCallbackQuerySchema = z.object({
  code: z.string().min(1, 'Authorization code is required'),
  state: z.string().min(16, 'Invalid OAuth state'),
});

const googleIdTokenSchema = z.object({
  idToken: z.string().min(20, 'Google ID token is required'),
  role: z.enum(['player', 'organizer', 'org_owner']).default('player'),
});

module.exports = {
  registerSchema,
  loginSchema,
  refreshSchema,
  logoutSchema,
  changePasswordSchema,
  sendOtpSchema,
  verifyOtpSchema,
  googleCallbackQuerySchema,
  googleIdTokenSchema,
};
