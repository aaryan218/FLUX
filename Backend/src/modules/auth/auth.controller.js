'use strict';

const config = require('../../shared/config/env');
const authService = require('./auth.service');

function extractMeta(req) {
  return {
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
    correlationId: req.correlationId,
  };
}

async function register(req, res, next) {
  try {
    const result = await authService.register({ ...req.body, meta: extractMeta(req) });
    return res.status(201).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function login(req, res, next) {
  try {
    const result = await authService.login({ ...req.body, meta: extractMeta(req) });
    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function refresh(req, res, next) {
  try {
    const result = await authService.refreshSession({ ...req.body, meta: extractMeta(req) });
    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function logout(req, res, next) {
  try {
    await authService.logout({
      userId: req.user.id,
      userRole: req.user.role,
      ...req.body,
      meta: extractMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Logged out', correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function changePassword(req, res, next) {
  try {
    await authService.changePassword({
      userId: req.user.id,
      ...req.body,
      meta: extractMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Password updated and all sessions revoked',
      correlationId: req.correlationId,
    });
  } catch (err) {
    return next(err);
  }
}

async function sendOtp(req, res, next) {
  try {
    const result = await authService.sendOtp(req.body);
    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function verifyOtp(req, res, next) {
  try {
    const result = await authService.verifyOtp({ ...req.body, meta: extractMeta(req) });
    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function googleRedirect(req, res, next) {
  try {
    const role = ['player', 'organizer', 'org_owner'].includes(req.query.role)
      ? req.query.role
      : 'player';
    const url = await authService.getGoogleConsentUrl(role);
    return res.redirect(url);
  } catch (err) {
    return next(err);
  }
}

async function googleCallback(req, res, next) {
  try {
    const result = await authService.authenticateWithGoogleCode({
      code: req.query.code,
      state: req.query.state,
      meta: extractMeta(req),
    });

    // If browser flow expects redirect back to SPA, pass tokens in URL hash (never server logs)
    if (req.headers.accept && req.headers.accept.includes('text/html')) {
      const hash = new URLSearchParams({
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        isNewUser: String(result.isNewUser),
      }).toString();
      return res.redirect(`${config.frontendUrl}/auth/callback#${hash}`);
    }

    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function googleIdToken(req, res, next) {
  try {
    const result = await authService.authenticateWithGoogleIdToken({
      ...req.body,
      meta: extractMeta(req),
    });
    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function me(req, res, next) {
  try {
    const user = await authService.getMe(req.user.id);
    return res.status(200).json({ success: true, data: { user }, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function exportData(req, res, next) {
  try {
    const exported = await authService.exportMyData(req.user.id);
    return res.status(200).json({ success: true, data: exported, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

async function deleteMe(req, res, next) {
  try {
    const result = await authService.deleteAccount({
      userId: req.user.id,
      userRole: req.user.role,
      meta: extractMeta(req),
    });
    return res.status(200).json({ success: true, data: result, correlationId: req.correlationId });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  register,
  login,
  refresh,
  logout,
  changePassword,
  sendOtp,
  verifyOtp,
  googleRedirect,
  googleCallback,
  googleIdToken,
  me,
  exportData,
  deleteMe,
};
