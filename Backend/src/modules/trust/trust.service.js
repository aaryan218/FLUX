'use strict';

const db = require('../../shared/db');
const { publishEvent } = require('../../shared/kafka/outbox');
const { ConflictError, NotFoundError } = require('../../shared/errors');

async function submitReport(reporterId, data, correlationId) {
  return db.withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO trust.reports (reporter_id, target_type, target_id, reason, details, evidence_urls)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [reporterId, data.targetType, data.targetId, data.reason, data.details ?? null, data.evidenceUrls || []]
    );

    await publishEvent(client, {
      schema: 'trust',
      aggregateType: 'report',
      aggregateId: rows[0].id,
      eventType: 'report.submitted',
      correlationId,
      payload: { reportId: rows[0].id, targetType: data.targetType, targetId: data.targetId },
    });

    return rows[0];
  });
}

async function raiseDispute(userId, data, correlationId) {
  return db.withTransaction(async (client) => {
    const evRes = await client.query(
      `SELECT * FROM tournaments.events WHERE id = $1 FOR UPDATE`,
      [data.tournamentId]
    );
    const event = evRes.rows[0];
    if (!event) throw new NotFoundError('Tournament not found');
    if (event.status !== 'dispute_window') {
      throw new ConflictError('Disputes can only be raised during the active dispute window');
    }

    const { rows } = await client.query(
      `INSERT INTO trust.disputes (tournament_id, match_result_id, raised_by, reason, evidence_urls, status)
       VALUES ($1, $2, $3, $4, $5, 'open')
       RETURNING *`,
      [data.tournamentId, data.matchResultId ?? null, userId, data.reason, data.evidenceUrls || []]
    );

    // Freeze affected match_results under review
    await client.query(
      `UPDATE tournaments.match_results
       SET verification_status = 'under_review'
       WHERE tournament_id = $1 ${data.matchResultId ? 'AND id = $2' : ''}`,
      data.matchResultId ? [data.tournamentId, data.matchResultId] : [data.tournamentId]
    );

    await publishEvent(client, {
      schema: 'trust',
      aggregateType: 'dispute',
      aggregateId: rows[0].id,
      eventType: 'result.disputed',
      correlationId,
      payload: { disputeId: rows[0].id, tournamentId: data.tournamentId },
    });

    return rows[0];
  });
}

async function getAdminQueue() {
  const [reports, disputes, verifications] = await Promise.all([
    db.query(`SELECT * FROM trust.reports WHERE status IN ('open', 'triaged') ORDER BY created_at ASC LIMIT 50`),
    db.query(`SELECT * FROM trust.disputes WHERE status IN ('open', 'under_review') ORDER BY created_at ASC LIMIT 50`),
    db.query(`SELECT * FROM trust.verifications WHERE status = 'pending' ORDER BY created_at ASC LIMIT 50`),
  ]);

  return {
    reports: reports.rows,
    disputes: disputes.rows,
    verifications: verifications.rows,
  };
}

async function writeAdminAudit(client, { actor, action, targetType, targetId, reasonCode, metadata = {}, ipAddress, correlationId }) {
  await client.query(
    `INSERT INTO trust.audit_logs (
      actor_id, actor_role, action, target_type, target_id, reason_code, metadata, ip_address, correlation_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [actor.id, actor.role, action, targetType, targetId, reasonCode, JSON.stringify(metadata), ipAddress ?? null, correlationId]
  );
}

async function decideVerification(verificationId, actor, { decision, reviewNotes, reasonCode }, meta = {}) {
  return db.withTransaction(async (client) => {
    const vRes = await client.query(
      `SELECT * FROM trust.verifications WHERE id = $1 FOR UPDATE`,
      [verificationId]
    );
    const verif = vRes.rows[0];
    if (!verif) throw new NotFoundError('Verification application not found');
    if (verif.status !== 'pending') throw new ConflictError(`Already ${verif.status}`);

    const updated = await client.query(
      `UPDATE trust.verifications
       SET status = $2, reviewed_by = $3, review_notes = $4, reviewed_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [verificationId, decision, actor.id, reviewNotes ?? null]
    );

    if (verif.entity_type === 'organizer') {
      await client.query(
        `UPDATE tournaments.organizers
         SET verification_status = $2,
             verified_at = CASE WHEN $2 = 'verified' THEN NOW() ELSE verified_at END,
             updated_at = NOW()
         WHERE id = $1`,
        [verif.entity_id, decision === 'approved' ? 'verified' : 'rejected']
      );
    } else if (verif.entity_type === 'player' && decision === 'approved') {
      await client.query(
        `UPDATE profiles.player_profiles SET is_verified = TRUE, updated_at = NOW() WHERE user_id = $1`,
        [verif.entity_id]
      );
    } else if (verif.entity_type === 'team' && decision === 'approved') {
      await client.query(
        `UPDATE profiles.teams SET is_verified = TRUE, updated_at = NOW() WHERE id = $1`,
        [verif.entity_id]
      );
    }

    await writeAdminAudit(client, {
      actor,
      action: `VERIFICATION_${decision.toUpperCase()}`,
      targetType: verif.entity_type,
      targetId: verif.entity_id,
      reasonCode,
      metadata: { verificationId, reviewNotes },
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
    });

    await publishEvent(client, {
      schema: 'trust',
      aggregateType: 'verification',
      aggregateId: verificationId,
      eventType: `verification.${decision}`,
      correlationId: meta.correlationId,
      payload: { verificationId, entityType: verif.entity_type, entityId: verif.entity_id },
    });

    return updated.rows[0];
  });
}

async function resolveDispute(disputeId, actor, { decision, resolutionNotes, reasonCode }, meta = {}) {
  return db.withTransaction(async (client) => {
    const dRes = await client.query(
      `SELECT * FROM trust.disputes WHERE id = $1 FOR UPDATE`,
      [disputeId]
    );
    const dispute = dRes.rows[0];
    if (!dispute) throw new NotFoundError('Dispute not found');
    if (['upheld', 'rejected'].includes(dispute.status)) {
      throw new ConflictError(`Dispute already ${dispute.status}`);
    }

    const updated = await client.query(
      `UPDATE trust.disputes
       SET status = $2, resolved_by = $3, resolution_notes = $4, resolved_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [disputeId, decision, actor.id, resolutionNotes ?? null]
    );

    if (decision === 'upheld') {
      // Revoke fraudulent result & achievements and emit compensating result.revoked event
      await client.query(
        `UPDATE tournaments.match_results
         SET verification_status = 'revoked'
         WHERE tournament_id = $1 ${dispute.match_result_id ? 'AND id = $2' : ''}`,
        dispute.match_result_id ? [dispute.tournament_id, dispute.match_result_id] : [dispute.tournament_id]
      );
      await client.query(
        `UPDATE tournaments.achievements
         SET verification_status = 'revoked'
         WHERE tournament_id = $1 ${dispute.match_result_id ? 'AND match_result_id = $2' : ''}`,
        dispute.match_result_id ? [dispute.tournament_id, dispute.match_result_id] : [dispute.tournament_id]
      );

      await publishEvent(client, {
        schema: 'trust',
        aggregateType: 'dispute',
        aggregateId: disputeId,
        eventType: 'result.revoked',
        correlationId: meta.correlationId,
        payload: { disputeId, tournamentId: dispute.tournament_id, matchResultId: dispute.match_result_id },
      });
    } else {
      // Restore match_results back to pending_window so finalize can complete
      await client.query(
        `UPDATE tournaments.match_results
         SET verification_status = 'pending_window'
         WHERE tournament_id = $1 AND verification_status = 'under_review'`,
        [dispute.tournament_id]
      );
    }

    await writeAdminAudit(client, {
      actor,
      action: `DISPUTE_${decision.toUpperCase()}`,
      targetType: 'dispute',
      targetId: disputeId,
      reasonCode,
      metadata: { tournamentId: dispute.tournament_id, resolutionNotes },
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
    });

    return updated.rows[0];
  });
}

async function resolveReport(reportId, actor, { status, resolutionNotes, reasonCode }, meta = {}) {
  return db.withTransaction(async (client) => {
    const rRes = await client.query(`SELECT * FROM trust.reports WHERE id = $1 FOR UPDATE`, [reportId]);
    if (!rRes.rows[0]) throw new NotFoundError('Report not found');

    const updated = await client.query(
      `UPDATE trust.reports
       SET status = $2, assigned_to = $3, resolution_notes = $4, resolved_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [reportId, status, actor.id, resolutionNotes ?? null]
    );

    await writeAdminAudit(client, {
      actor,
      action: `REPORT_${status.toUpperCase()}`,
      targetType: rRes.rows[0].target_type,
      targetId: rRes.rows[0].target_id,
      reasonCode,
      metadata: { reportId, resolutionNotes },
      ipAddress: meta.ipAddress,
      correlationId: meta.correlationId,
    });

    await publishEvent(client, {
      schema: 'trust',
      aggregateType: 'report',
      aggregateId: reportId,
      eventType: 'report.resolved',
      correlationId: meta.correlationId,
      payload: { reportId, status },
    });

    return updated.rows[0];
  });
}

module.exports = {
  submitReport,
  raiseDispute,
  getAdminQueue,
  decideVerification,
  resolveDispute,
  resolveReport,
};
