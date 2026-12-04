import type { IncomingMessage, ServerResponse } from 'node:http';
import { readJsonBody, sendJson, sendError } from '../common/http.js';
import { authenticatedStaff } from '../auth/session.js';
import { janitouStore } from '../../services/store.js';

export async function handleCustomerRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string
): Promise<boolean> {
  if (pathname === '/api/v1/customers') {
    if (method === 'GET') {
      sendJson(res, 200, { customers: janitouStore.getCustomers() });
      return true;
    }

    if (method === 'POST') {
      const body = await readJsonBody<{
        companyName?: string;
        contactName: string;
        phone: string;
        email?: string;
        deliveryAddress: string;
        wilaya?: string;
        commune?: string;
        deliveryNotes?: string;
        dietaryPreferences?: string[];
      }>(req);

      if (!body.contactName || !body.phone || !body.deliveryAddress) {
        sendError(
          res,
          400,
          'Validation Error',
          'contactName, phone, and deliveryAddress are required.'
        );
        return true;
      }

      const customer = janitouStore.createCustomer({
        companyName: body.companyName?.trim(),
        contactName: body.contactName.trim(),
        phone: body.phone.trim(),
        email: body.email?.trim() || '',
        deliveryAddress: body.deliveryAddress.trim(),
        wilaya: body.wilaya?.trim() || 'Alger',
        commune: body.commune?.trim() || 'Centre',
        deliveryNotes: body.deliveryNotes?.trim(),
        dietaryPreferences: body.dietaryPreferences || ['Standard'],
      });

      sendJson(res, 201, { customer });
      return true;
    }
  }

  // DOC-26 §5: Bulk customer import
  if (pathname === '/api/v1/customers/import' && method === 'POST') {
    const body = await readJsonBody<{ rows?: unknown[] }>(req);
    if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > 500) {
      sendError(res, 400, 'Validation Error', 'rows (1..500 éléments) requis.');
      return true;
    }
    const actor = authenticatedStaff(req);
    const result = janitouStore.importCustomersBatch(
      body.rows as Parameters<typeof janitouStore.importCustomersBatch>[0],
      actor ? { id: actor.id, name: actor.fullName } : undefined
    );
    sendJson(res, 200, result);
    return true;
  }

  const customerDiscountMatch = pathname.match(/^\/api\/v1\/customers\/([^/]+)\/discount$/);
  if (customerDiscountMatch && method === 'PATCH') {
    const body = await readJsonBody<{ percent?: number }>(req);
    if (typeof body.percent !== 'number') {
      sendError(res, 400, 'Validation Error', 'percent est requis.');
      return true;
    }
    const actor = authenticatedStaff(req);
    try {
      const customer = janitouStore.setCustomerDiscount(
        customerDiscountMatch[1],
        body.percent,
        actor ? { id: actor.id, name: actor.fullName } : undefined
      );
      if (!customer) {
        sendError(res, 404, 'Not Found', `Client '${customerDiscountMatch[1]}' introuvable.`);
        return true;
      }
      sendJson(res, 200, { customer });
    } catch (error) {
      sendError(res, 400, 'Validation Error', error instanceof Error ? error.message : 'Remise invalide.');
    }
    return true;
  }

  const extraOverridesMatch = pathname.match(/^\/api\/v1\/customers\/([^/]+)\/extra-overrides$/);
  if (extraOverridesMatch && method === 'PATCH') {
    const body = await readJsonBody<{ overrides?: Record<string, number> }>(req);
    if (!body.overrides || typeof body.overrides !== 'object' || Array.isArray(body.overrides)) {
      sendError(res, 400, 'Validation Error', 'overrides doit être un objet { extraName: maxQty }.');
      return true;
    }
    const actor = authenticatedStaff(req);
    const customer = janitouStore.setCustomerExtraOverrides(
      extraOverridesMatch[1],
      body.overrides,
      actor ? { id: actor.id, name: actor.fullName } : undefined
    );
    if (!customer) {
      sendError(res, 404, 'Not Found', `Client '${extraOverridesMatch[1]}' introuvable.`);
      return true;
    }
    sendJson(res, 200, { customer });
    return true;
  }

  const sendProgramMatch = pathname.match(/^\/api\/v1\/customers\/([^/]+)\/send-program-whatsapp$/);
  if (sendProgramMatch && method === 'POST') {
    const body = await readJsonBody<{ startDate?: string }>(req).catch(() => ({} as { startDate?: string }));
    const actor = authenticatedStaff(req);
    const result = janitouStore.sendWeeklyProgramViaWhatsApp(
      sendProgramMatch[1],
      body.startDate,
      actor ? { id: actor.id, name: actor.fullName } : undefined
    );
    if (!result.queued) {
      const status = result.reason === 'CUSTOMER_NOT_FOUND' ? 404 : 400;
      const msg =
        result.reason === 'CUSTOMER_NOT_FOUND'
          ? `Client '${sendProgramMatch[1]}' introuvable.`
          : 'Numéro de téléphone manquant pour l’envoi WhatsApp.';
      sendError(res, status, status === 404 ? 'Not Found' : 'Validation Error', msg);
      return true;
    }
    sendJson(res, 200, { queued: true, message: result.message });
    return true;
  }

  const customerDetailMatch = pathname.match(/^\/api\/v1\/customers\/([^/]+)$/);
  if (customerDetailMatch && method === 'GET') {
    const customerId = customerDetailMatch[1];
    const customer = janitouStore.getCustomers().find((c) => c.id === customerId);
    if (!customer) {
      sendError(res, 404, 'Not Found', `Client '${customerId}' introuvable.`);
      return true;
    }

    const balance = customer.accountBalance ?? 0;
    const customerOrders = janitouStore.getOrders().filter((o) => o.customerId === customerId);
    const customerInvoices = janitouStore.getInvoices().filter((i) => i.customerId === customerId);

    sendJson(res, 200, {
      customer,
      balance,
      ordersCount: customerOrders.length,
      recentOrders: customerOrders.slice(-5),
      invoices: customerInvoices,
    });
    return true;
  }

  return false;
}
