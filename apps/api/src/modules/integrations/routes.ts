import type { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readJsonBody, sendError, sendJson, sanitizeString } from '../common/http.js';
import { authenticatedStaff } from '../auth/session.js';
import { janitouStore } from '../../services/store.js';

function verifySharedSecret(provided: string | undefined, expected: string | undefined): boolean {
  if (!expected) return true;
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handleIntegrationRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string
): Promise<boolean> {
  // Public webhook for WhatsApp / Twilio delivery receipts (protected by MESSAGING_WEBHOOK_SECRET if set)
  if (pathname === '/api/v1/webhooks/messaging' && method === 'POST') {
    const expectedSecret = process.env.MESSAGING_WEBHOOK_SECRET;
    const headerSecret = req.headers['x-webhook-secret'];
    if (!verifySharedSecret(typeof headerSecret === 'string' ? headerSecret : undefined, expectedSecret)) {
      sendError(res, 401, 'Unauthorized', 'Signature webhook invalide.');
      return true;
    }
    const body = await readJsonBody<{
      messageId?: string;
      status?: 'DELIVERED' | 'READ' | 'FAILED';
      detail?: string;
    }>(req);
    if (!body.messageId || !['DELIVERED', 'READ', 'FAILED'].includes(String(body.status))) {
      sendError(res, 400, 'Validation Error', 'messageId et status (DELIVERED|READ|FAILED) requis.');
      return true;
    }
    const updated = janitouStore.updateOutboundMessageStatus(
      body.messageId,
      body.status!,
      body.detail ? sanitizeString(body.detail) : undefined
    );
    if (!updated) {
      sendError(res, 404, 'Not Found', `Message '${body.messageId}' introuvable.`);
      return true;
    }
    sendJson(res, 200, { message: updated });
    return true;
  }

  // Electronic payment gateway callback (CIB / EDAHABIA / PSP)
  if (pathname === '/api/v1/webhooks/payment-gateway' && method === 'POST') {
    const expectedSecret = process.env.PAYMENT_GATEWAY_SECRET;
    const headerSecret = req.headers['x-gateway-secret'];
    if (!verifySharedSecret(typeof headerSecret === 'string' ? headerSecret : undefined, expectedSecret)) {
      sendError(res, 401, 'Unauthorized', 'Signature passerelle de paiement invalide.');
      return true;
    }
    const body = await readJsonBody<{
      customerId?: string;
      invoiceId?: string;
      amount?: number;
      transactionRef?: string;
      status?: 'SUCCEEDED' | 'FAILED';
    }>(req);
    if (
      !body.customerId ||
      typeof body.amount !== 'number' ||
      body.amount <= 0 ||
      body.status !== 'SUCCEEDED'
    ) {
      sendError(res, 400, 'Validation Error', 'customerId, amount > 0 et status=SUCCEEDED requis.');
      return true;
    }
    const payment = janitouStore.recordPayment({
      customerId: body.customerId,
      amount: body.amount,
      paymentMethod: 'BANK_TRANSFER',
      invoiceId: body.invoiceId,
      notes: `Paiement électronique (${sanitizeString(body.transactionRef || 'PSP')})`,
    });
    sendJson(res, 201, { payment });
    return true;
  }

  // Consolidated ERP accounting export (DOC-26 §4 + Phase 3 Ligne 03)
  if (pathname === '/api/v1/integrations/erp/export' && method === 'GET') {
    const actor = authenticatedStaff(req);
    const snapshot = janitouStore.exportAccountingErpSnapshot();
    janitouStore.recordAuditEntry(
      actor ? { id: actor.id, name: actor.fullName } : undefined,
      'EXPORT_ERP_ACCOUNTING',
      'ACCOUNTING',
      'erp',
      undefined,
      { invoices: snapshot.invoices.length, payments: snapshot.payments.length }
    );
    sendJson(res, 200, snapshot);
    return true;
  }

  return false;
}
