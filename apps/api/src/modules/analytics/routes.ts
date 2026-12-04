import type { IncomingMessage, ServerResponse } from 'node:http';
import { MealServiceTime, type CustomReportQuery } from '@janitou/common';
import { readJsonBody, sendJson, sendError, checkRoleAccess } from '../common/http.js';
import { authenticatedStaff } from '../auth/session.js';
import { janitouStore, OFFICIAL_REPORTS_CATALOG } from '../../services/store.js';

export async function handleAnalyticsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
  searchParams: URLSearchParams
): Promise<boolean> {
  // Financial analytics
  if (pathname === '/api/v1/analytics/financials' && method === 'GET') {
    if (!checkRoleAccess(req, ['ADMIN', 'OPERATIONS_MANAGER', 'FINANCE_MANAGER'])) {
      sendError(res, 403, 'Forbidden', 'Accès interdit aux données financières pour ce profil.');
      return true;
    }
    const date = searchParams.get('date') || undefined;
    const analytics = janitouStore.getFinancialAnalytics(date);
    sendJson(res, 200, { analytics });
    return true;
  }

  // Production CSV export
  if (pathname === '/api/v1/export/production' && method === 'GET') {
    const date = searchParams.get('date') || new Date().toISOString().split('T')[0];
    const serviceTime = (searchParams.get('serviceTime') as MealServiceTime) || undefined;
    const csvContent = janitouStore.exportProductionSheetCsv(date, serviceTime);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="production-sheet-${date}.csv"`,
    });
    res.end(csvContent);
    return true;
  }

  // Delivery manifest CSV export
  if (pathname === '/api/v1/export/delivery' && method === 'GET') {
    const date = searchParams.get('date') || new Date().toISOString().split('T')[0];
    const serviceTime = (searchParams.get('serviceTime') as MealServiceTime) || undefined;
    const csvContent = janitouStore.exportDeliveryManifestCsv(date, serviceTime);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="delivery-manifest-${date}.csv"`,
    });
    res.end(csvContent);
    return true;
  }

  // Invoices & Accounting
  if (pathname === '/api/v1/accounting/invoices' && method === 'GET') {
    const customerId = searchParams.get('customerId') || undefined;
    sendJson(res, 200, { invoices: janitouStore.getInvoices(customerId) });
    return true;
  }

  // Printable PDF-ready HTML invoice (DOC-26 §6)
  const printableInvoiceMatch = pathname.match(/^\/api\/v1\/accounting\/invoices\/([^/]+)\/printable$/);
  if (printableInvoiceMatch && method === 'GET') {
    const html = janitouStore.renderPrintableInvoiceHtml(printableInvoiceMatch[1]);
    if (!html) {
      sendError(res, 404, 'Not Found', `Facture '${printableInvoiceMatch[1]}' introuvable.`);
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return true;
  }

  // Payments
  if (pathname === '/api/v1/accounting/payments') {
    if (method === 'GET') {
      const customerId = searchParams.get('customerId') || undefined;
      sendJson(res, 200, { payments: janitouStore.getPayments(customerId) });
      return true;
    }
    if (method === 'POST') {
      const body = await readJsonBody<{
        customerId: string;
        amount: number;
        paymentMethod: 'CASH' | 'CHECK' | 'BANK_TRANSFER' | 'PREPAID_CREDIT';
        invoiceId?: string;
        notes?: string;
      }>(req);

      if (
        !body.customerId ||
        typeof body.amount !== 'number' ||
        body.amount <= 0 ||
        isNaN(body.amount) ||
        !body.paymentMethod
      ) {
        sendError(
          res,
          400,
          'Validation Error',
          'customerId, positive amount, and paymentMethod are required.'
        );
        return true;
      }

      const payment = janitouStore.recordPayment({
        customerId: body.customerId,
        amount: body.amount,
        paymentMethod: body.paymentMethod,
        invoiceId: body.invoiceId,
        notes: body.notes?.trim(),
      });
      sendJson(res, 201, { payment });
      return true;
    }
  }

  // Invoice discount — percentage or fixed amount, routes exceptional discounts (>15% or >10,000 DZD) through N1->N2 approvals for non-ADMIN.
  const invoiceDiscountMatch = pathname.match(/^\/api\/v1\/accounting\/invoices\/([^/]+)\/discount$/);
  if (invoiceDiscountMatch && method === 'PATCH') {
    const body = await readJsonBody<{ type?: 'PERCENT' | 'FIXED'; value?: number; reason?: string }>(req);
    if (!body.type || typeof body.value !== 'number') {
      sendError(res, 400, 'Validation Error', 'type et value sont requis.');
      return true;
    }
    const actor = authenticatedStaff(req);
    const requiresWorkflow =
      Boolean(actor && actor.role !== 'ADMIN') &&
      ((body.type === 'PERCENT' && body.value > 15) || (body.type === 'FIXED' && body.value > 10000));
    if (requiresWorkflow && actor) {
      const targetInv = janitouStore.getInvoices().find((i) => i.id === invoiceDiscountMatch[1]);
      if (!targetInv) {
        sendError(res, 404, 'Not Found', `Facture '${invoiceDiscountMatch[1]}' introuvable.`);
        return true;
      }
      const approval = janitouStore.createApprovalRequest(
        {
          entityType: 'INVOICE_DISCOUNT',
          entityId: targetInv.id,
          requestType: 'EXCEPTIONAL_DISCOUNT',
          title: `Remise exceptionnelle ${targetInv.invoiceNumber} (${body.type === 'PERCENT' ? `${body.value}%` : `${body.value} DZD`})`,
          reason: body.reason?.trim() || 'Dépassement du seuil standard (>15% ou >10 000 DZD)',
          amountDzd: body.type === 'FIXED' ? body.value : Math.round((targetInv.totalAmount * body.value) / 100),
          payload: { type: body.type, value: body.value },
        },
        { id: actor.id, name: actor.fullName }
      );
      sendJson(res, 202, {
        pendingApproval: true,
        approval,
        message: 'Remise exceptionnelle soumise au workflow d’approbation multi-niveaux (N1 → N2).',
      });
      return true;
    }
    try {
      const invoice = janitouStore.applyInvoiceDiscount(
        invoiceDiscountMatch[1],
        body.type,
        body.value,
        actor ? { id: actor.id, name: actor.fullName } : undefined
      );
      if (!invoice) {
        sendError(res, 404, 'Not Found', `Facture '${invoiceDiscountMatch[1]}' introuvable.`);
        return true;
      }
      sendJson(res, 200, { invoice });
    } catch (error) {
      sendError(res, 400, 'Validation Error', error instanceof Error ? error.message : 'Remise invalide.');
    }
    return true;
  }

  // WhatsApp notification for an invoice (DOC-26)
  const invoiceWhatsappMatch = pathname.match(/^\/api\/v1\/accounting\/invoices\/([^/]+)\/send-whatsapp$/);
  if (invoiceWhatsappMatch && method === 'POST') {
    const actor = authenticatedStaff(req);
    const result = janitouStore.sendInvoiceViaWhatsApp(
      invoiceWhatsappMatch[1],
      actor ? { id: actor.id, name: actor.fullName } : undefined
    );
    if (!result.queued) {
      const status = result.reason === 'INVOICE_NOT_FOUND' ? 404 : 400;
      const msg =
        result.reason === 'INVOICE_NOT_FOUND'
          ? `Facture '${invoiceWhatsappMatch[1]}' introuvable.`
          : 'Numéro de téléphone client manquant pour WhatsApp.';
      sendError(res, status, status === 404 ? 'Not Found' : 'Validation Error', msg);
      return true;
    }
    sendJson(res, 200, { queued: true, message: result.message });
    return true;
  }

  // Customer statement
  const statementMatch = pathname.match(/^\/api\/v1\/accounting\/statements\/([^/]+)$/);
  if (statementMatch && method === 'GET') {
    const customerId = statementMatch[1];
    const statement = janitouStore.getCustomerStatement(customerId);
    if (!statement.customer) {
      sendError(res, 404, 'Not Found', `Client '${customerId}' introuvable.`);
      return true;
    }
    sendJson(res, 200, { statement });
    return true;
  }

  // Official Reports Hub (45 rapports officiels)
  if (pathname === '/api/v1/reports' && method === 'GET') {
    sendJson(res, 200, { reports: OFFICIAL_REPORTS_CATALOG, total: OFFICIAL_REPORTS_CATALOG.length });
    return true;
  }

  const reportDetailMatch = pathname.match(/^\/api\/v1\/reports\/([0-9]+)$/);
  if (reportDetailMatch && method === 'GET') {
    const reportId = parseInt(reportDetailMatch[1], 10);
    const date = searchParams.get('date') || undefined;
    const result = janitouStore.generateReport(reportId, date);
    sendJson(res, 200, { report: result });
    return true;
  }

  // Phase 2: Custom Dynamic Report Builder (08)
  if (pathname === '/api/v1/reports/custom-builder' && method === 'POST') {
    const query = await readJsonBody<CustomReportQuery>(req);
    const report = janitouStore.buildCustomReport(query);
    sendJson(res, 200, { report });
    return true;
  }

  if (pathname === '/api/v1/reports/custom-builder/csv' && method === 'POST') {
    const query = await readJsonBody<CustomReportQuery>(req);
    const csvContent = janitouStore.exportCustomReportCsv(query);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="custom-report.csv"',
    });
    res.end(csvContent);
    return true;
  }

  // DOC-26 §6: Excel SpreadsheetML export (.xls)
  if (pathname === '/api/v1/reports/custom-builder/excel' && method === 'POST') {
    const query = await readJsonBody<CustomReportQuery>(req);
    const xml = janitouStore.exportCustomReportExcelXml(query);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
      'Content-Disposition': 'attachment; filename="custom-report.xls"',
    });
    res.end(xml);
    return true;
  }

  // Phase 2: Immutable Accounting Ledger & Cryptographic Verification (06)
  if (pathname === '/api/v1/accounting/ledger' && method === 'GET') {
    if (!checkRoleAccess(req, ['ADMIN', 'OPERATIONS_MANAGER', 'FINANCE_MANAGER'])) {
      sendError(res, 403, 'Forbidden', 'Accès réservé à la direction financière.');
      return true;
    }
    const limit = parseInt(searchParams.get('limit') || '100', 10);
    const entries = janitouStore.getLedgerEntries(limit);
    sendJson(res, 200, { entries, count: entries.length });
    return true;
  }

  if (pathname === '/api/v1/accounting/ledger/verify' && method === 'GET') {
    if (!checkRoleAccess(req, ['ADMIN', 'OPERATIONS_MANAGER', 'FINANCE_MANAGER'])) {
      sendError(res, 403, 'Forbidden', 'Accès réservé à la direction financière.');
      return true;
    }
    const verification = janitouStore.verifyLedgerIntegrity();
    sendJson(res, 200, { verification });
    return true;
  }

  return false;
}
