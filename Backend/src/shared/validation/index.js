'use strict';

const { BadRequestError } = require('../errors');

/**
 * Zod validation middleware for request body, query, and params.
 * Assigns parsed/coerced values back onto req so controllers receive clean data.
 */
function validate(schemas = {}) {
  return (req, _res, next) => {
    try {
      if (schemas.params) {
        const parsed = schemas.params.safeParse(req.params);
        if (!parsed.success) {
          return next(new BadRequestError('Invalid route parameters', parsed.error.flatten(), 'VALIDATION_ERROR'));
        }
        req.params = parsed.data;
      }

      if (schemas.query) {
        const parsed = schemas.query.safeParse(req.query);
        if (!parsed.success) {
          return next(new BadRequestError('Invalid query parameters', parsed.error.flatten(), 'VALIDATION_ERROR'));
        }
        req.query = parsed.data;
      }

      if (schemas.body) {
        const parsed = schemas.body.safeParse(req.body);
        if (!parsed.success) {
          return next(new BadRequestError('Invalid request payload', parsed.error.flatten(), 'VALIDATION_ERROR'));
        }
        req.body = parsed.data;
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { validate };
