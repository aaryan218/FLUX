'use strict';

const express = require('express');
const { validate } = require('../../shared/validation');
const { requireAuth } = require('../../shared/auth/middleware');
const { authStrictLimiter } = require('../../shared/ratelimit');
const schemas = require('./auth.schema');
const controller = require('./auth.controller');

const router = express.Router();

// Standard Email / Password Auth
router.post('/register', authStrictLimiter, validate({ body: schemas.registerSchema }), controller.register);
router.post('/login', authStrictLimiter, validate({ body: schemas.loginSchema }), controller.login);
router.post('/refresh', authStrictLimiter, validate({ body: schemas.refreshSchema }), controller.refresh);
router.post('/logout', requireAuth, validate({ body: schemas.logoutSchema }), controller.logout);
router.post('/change-password', requireAuth, validate({ body: schemas.changePasswordSchema }), controller.changePassword);

// OTP Auth (Email / Phone)
router.post('/otp/send', authStrictLimiter, validate({ body: schemas.sendOtpSchema }), controller.sendOtp);
router.post('/otp/verify', authStrictLimiter, validate({ body: schemas.verifyOtpSchema }), controller.verifyOtp);

// Google OAuth 2.0 (Authorization Code + One-Tap ID Token)
router.get('/google', controller.googleRedirect);
router.get('/google/callback', validate({ query: schemas.googleCallbackQuerySchema }), controller.googleCallback);
router.post('/google/token', authStrictLimiter, validate({ body: schemas.googleIdTokenSchema }), controller.googleIdToken);

// Authenticated Identity Check, Data Export & Deletion (DPDP/GDPR)
router.get('/me', requireAuth, controller.me);
router.get('/export', requireAuth, controller.exportData);
router.delete('/me', requireAuth, controller.deleteMe);

module.exports = router;
