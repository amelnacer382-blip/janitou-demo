import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleRequest } from '../src/router.js';
import { janitouStore } from '../src/services/store.js';
import { MealServiceTime } from '@janitou/common';

async function startServer(): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  server.listen(0, '127.0.0.1', () => onListening());
  await listening;
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

async function login(base: string, email: string, password: string): Promise<string> {
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { token: string };
  return body.token;
}

test('Phase 2 — Advanced Modules & Automation Suite', async (t) => {
  const { base, close } = await startServer();
  t.after(close);
  t.after(() => {
    janitouStore.updateAdvancedRules({
      maxPastaPerWeek: 1,
      allowSameDayFries: false,
      allowSameDayMincedMeat: false,
    });
  });

  const adminToken = await login(base, 'admin@janitou.dz', 'Admin@2026');
  const chefToken = await login(base, 'chef@janitou.dz', 'Chef@2026');

  const authHeaders = {
    Authorization: `Bearer ${adminToken}`,
    'Content-Type': 'application/json',
  };

  // 1. Advanced Rules Engine & Dynamic Configuration (02)
  {
    const getRes = await fetch(`${base}/api/v1/rules/config`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(getRes.status, 200);
    const { config } = (await getRes.json()) as { config: { maxPastaPerWeek: number; allowSameDayFries: boolean } };
    assert.equal(config.maxPastaPerWeek, 1);
    assert.equal(config.allowSameDayFries, false);

    // Chef cannot modify rules
    const forbiddenRes = await fetch(`${base}/api/v1/rules/config`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${chefToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxPastaPerWeek: 3 }),
    });
    assert.equal(forbiddenRes.status, 403);

    // Admin updates rules dynamically
    const putRes = await fetch(`${base}/api/v1/rules/config`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        maxPastaPerWeek: 3,
        allowSameDayFries: true,
      }),
    });
    assert.equal(putRes.status, 200);
    const updated = (await putRes.json()) as { config: { maxPastaPerWeek: number; allowSameDayFries: boolean } };
    assert.equal(updated.config.maxPastaPerWeek, 3);
    assert.equal(updated.config.allowSameDayFries, true);

    // Verify rules are applied in store
    assert.equal(janitouStore.getAdvancedRules().maxPastaPerWeek, 3);
  }

  // 2. Shareable iCalendar Export (01)
  {
    const icsRes = await fetch(`${base}/api/v1/meal-plans/calendar.ics`);
    assert.equal(icsRes.status, 200);
    assert.ok(icsRes.headers.get('content-type')?.includes('text/calendar'));
    const icsContent = await icsRes.text();
    assert.ok(icsContent.includes('BEGIN:VCALENDAR'));
    assert.ok(icsContent.includes('PRODID:-//JANITOU FOOD//Menu Planning Platform//FR'));
    assert.ok(icsContent.includes('END:VCALENDAR'));
  }

  // 3. Advanced Shortage Simulation & Smart Suggestions (04)
  {
    const today = new Date().toISOString().split('T')[0];
    const simRes = await fetch(`${base}/api/v1/production/shortages/simulate?date=${today}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(simRes.status, 200);
    const { simulation } = (await simRes.json()) as {
      simulation: {
        date: string;
        hasShortage: boolean;
        shortages: Array<{ ingredientName: string; suggestedSubstitution?: { name: string } }>;
        impactedOrdersSummary: { totalImpactedOrders: number };
        recommendations: string[];
      };
    };
    assert.equal(simulation.date, today);
    assert.ok(Array.isArray(simulation.shortages));
    assert.ok(Array.isArray(simulation.recommendations));
    assert.ok(simulation.recommendations.length > 0);
  }

  // 4. Advanced Delivery Run Optimization & Multi-Vehicle Clustering (05)
  {
    const today = new Date().toISOString().split('T')[0];
    const optRes = await fetch(`${base}/api/v1/delivery/optimize-runs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        date: today,
        serviceTime: 'LUNCH',
        persist: false,
      }),
    });
    assert.equal(optRes.status, 200);
    const { optimization } = (await optRes.json()) as {
      optimization: {
        date: string;
        totalOrders: number;
        totalMealBoxes: number;
        optimizedRuns: Array<{
          runId: string;
          zoneName: string;
          totalMealBoxes: number;
          stops: unknown[];
          driverCompensationDZD: number;
        }>;
      };
    };
    assert.equal(optimization.date, today);
    assert.ok(Array.isArray(optimization.optimizedRuns));
  }

  // 5. Custom Dynamic Report Builder & CSV Export (08)
  {
    // JSON Report
    const repRes = await fetch(`${base}/api/v1/reports/custom-builder`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'Rapport Test Trimestriel',
      }),
    });
    assert.equal(repRes.status, 200);
    const { report } = (await repRes.json()) as {
      report: {
        title: string;
        summary: { ordersCount: number; totalRevenue: number; grossMargin: number };
        records: unknown[];
      };
    };
    assert.equal(report.title, 'Rapport Test Trimestriel');
    assert.ok(report.summary.ordersCount >= 0);

    // CSV Download
    const csvRes = await fetch(`${base}/api/v1/reports/custom-builder/csv`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'Export Test CSV',
      }),
    });
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.headers.get('content-type')?.includes('text/csv'));
    const csv = await csvRes.text();
    assert.ok(csv.includes('RAPPORT'));
    assert.ok(csv.includes('Date'));
  }

  // 6. Immutable Financial Ledger & Proof Chain (06)
  {
    // Record transactions
    janitouStore.recordLedgerEntry({
      type: 'INVOICE_ISSUED',
      referenceId: 'INV-TEST-001',
      customerId: 'cust-1',
      customerName: 'Entreprise Sonatrach',
      debit: 0,
      credit: 55000,
      notes: 'Facture mensuelle catering',
    });

    janitouStore.recordLedgerEntry({
      type: 'PAYMENT_RECEIVED',
      referenceId: 'REC-TEST-001',
      customerId: 'cust-1',
      customerName: 'Entreprise Sonatrach',
      debit: 55000,
      credit: 0,
      notes: 'Règlement par virement bancaire BNA',
    });

    // Check ledger entries
    const ledgerRes = await fetch(`${base}/api/v1/accounting/ledger?limit=10`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(ledgerRes.status, 200);
    const { entries, count } = (await ledgerRes.json()) as {
      entries: Array<{ previousHash: string; currentHash: string; referenceId: string }>;
      count: number;
    };
    assert.ok(count >= 2);
    assert.ok(entries[0].currentHash);
    assert.ok(entries[0].previousHash);

    // Verify cryptographic integrity
    const verifyRes = await fetch(`${base}/api/v1/accounting/ledger/verify`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(verifyRes.status, 200);
    const { verification } = (await verifyRes.json()) as {
      verification: { isValid: boolean; chainIntact: boolean; totalEntries: number };
    };
    assert.equal(verification.isValid, true);
    assert.equal(verification.chainIntact, true);
    assert.ok(verification.totalEntries >= 2);
  }

  // 7. Dynamic Saturday Rule Configuration (02)
  {
    const saturday = '2026-11-28'; // Saturday
    janitouStore.createMealPlan({
      date: saturday,
      serviceTime: MealServiceTime.LUNCH,
      mainCourseRecipeId: janitouStore.getRecipes()[0].id,
    });
    janitouStore.updateAdvancedRules({ saturdayMaxPrepMinutes: 20 });
    const warnRes = await fetch(`${base}/api/v1/meal-plans/validate-rules`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(warnRes.status, 200);
    const warnBody = (await warnRes.json()) as { violations: Array<{ ruleName: string }> };
    assert.ok(Array.isArray(warnBody.violations));
    assert.ok(warnBody.violations.some((v) => v.ruleName === 'SAMEDI_REPAS_FACILE'));

    janitouStore.updateAdvancedRules({ saturdayMaxPrepMinutes: 120 });
    const passRes = await fetch(`${base}/api/v1/meal-plans/validate-rules`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(passRes.status, 200);
    const passBody = (await passRes.json()) as { violations: Array<{ ruleName: string }> };
    assert.equal(
      passBody.violations.some((v) => v.ruleName === 'SAMEDI_REPAS_FACILE'),
      false
    );
  }

  // 8. 9 Staff Roles + Fine-Grained Permission Overrides (07)
  {
    const finUser = janitouStore.createStaffUser({
      email: `fin-${Date.now()}@janitou.dz`,
      fullName: 'Responsable Finance Test',
      phone: '0551 11 22 33',
      role: 'FINANCE_MANAGER',
      password: 'Finance@2026',
    });
    const drvUser = janitouStore.createStaffUser({
      email: `drv-${Date.now()}@janitou.dz`,
      fullName: 'Chauffeur Réel Karim',
      phone: '0552 33 44 55',
      role: 'DELIVERY_DRIVER',
      password: 'Driver@2026',
    });
    const supUser = janitouStore.createStaffUser({
      email: `sup-${Date.now()}@janitou.dz`,
      fullName: 'Support Client Test',
      role: 'CUSTOMER_SUPPORT',
      password: 'Support@2026',
      permissionOverrides: { allow: ['accounting.read'], deny: ['customers.write'] },
    });

    const finToken = await login(base, finUser.email, 'Finance@2026');
    const supToken = await login(base, supUser.email, 'Support@2026');

    const finLedgerRes = await fetch(`${base}/api/v1/accounting/ledger`, {
      headers: { Authorization: `Bearer ${finToken}` },
    });
    assert.equal(finLedgerRes.status, 200);

    // Override allow: accounting.read works; deny: customers.write blocks POST /customers
    const supInvRes = await fetch(`${base}/api/v1/accounting/invoices`, {
      headers: { Authorization: `Bearer ${supToken}` },
    });
    assert.equal(supInvRes.status, 200);
    const supDenyRes = await fetch(`${base}/api/v1/customers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${supToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contactName: 'Test', phone: '0550112233', deliveryAddress: 'Alger' }),
    });
    assert.equal(supDenyRes.status, 403);

    // Real driver assignment on Delivery Optimization + Live GPS tracking
    const optRes = await fetch(`${base}/api/v1/delivery/optimize-runs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ date: '2026-04-06', serviceTime: MealServiceTime.LUNCH, persist: true }),
    });
    assert.equal(optRes.status, 200);
    const optBody = (await optRes.json()) as {
      optimization: { optimizedRuns: Array<{ runId: string; driverName: string }> };
    };
    if (optBody.optimization.optimizedRuns.length > 0) {
      const firstRun = optBody.optimization.optimizedRuns[0];
      assert.notEqual(firstRun.driverName, 'Chauffeur Assigné');
      assert.equal(firstRun.driverName, drvUser.fullName);

      const drvToken = await login(base, drvUser.email, 'Driver@2026');
      const gpsRes = await fetch(`${base}/api/v1/delivery/runs/${firstRun.runId}/location`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${drvToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat: 36.7538, lng: 3.0588, accuracyMeters: 15 }),
      });
      assert.equal(gpsRes.status, 200);
      const gpsBody = (await gpsRes.json()) as {
        deliveryRun: { status: string; liveLocation?: { lat: number; lng: number } };
      };
      assert.equal(gpsBody.deliveryRun.status, 'DISPATCHED');
      assert.equal(gpsBody.deliveryRun.liveLocation?.lat, 36.7538);
    }

    // Exceptional discount (>15%) by FINANCE_MANAGER auto-routes to multi-level approval (202)
    const invTarget = janitouStore.getInvoices()[0];
    if (invTarget) {
      const excDiscRes = await fetch(`${base}/api/v1/accounting/invoices/${invTarget.id}/discount`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${finToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'PERCENT', value: 25 }),
      });
      assert.equal(excDiscRes.status, 202);
      const excDiscBody = (await excDiscRes.json()) as {
        pendingApproval: boolean;
        approval: { id: string; status: string };
      };
      assert.equal(excDiscBody.pendingApproval, true);
      assert.equal(excDiscBody.approval.status, 'PENDING');
    }
  }

  // 9. Multi-Level Approval Workflow (03) & Shortage Auto-Substitution (04)
  {
    const finToken = await login(base, 'ops@janitou.dz', 'Ops@2026');
    const createApr = await fetch(`${base}/api/v1/approvals`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${chefToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entityType: 'CONTRACT_EXCEPTION',
        entityId: 'cust-1',
        title: 'Extension horaire exceptionnelle',
        reason: 'Livraison événementielle',
        amountDzd: 65000,
      }),
    });
    assert.equal(createApr.status, 201);
    const { approval } = (await createApr.json()) as { approval: { id: string; status: string } };
    assert.equal(approval.status, 'PENDING');

    const s1 = await fetch(`${base}/api/v1/approvals/${approval.id}/review`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${finToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVE', notes: 'OK N1' }),
    });
    assert.equal(s1.status, 200);
    assert.equal(((await s1.json()) as { approval: { status: string } }).approval.status, 'STAGE_1_APPROVED');

    const s2 = await fetch(`${base}/api/v1/approvals/${approval.id}/review`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ decision: 'APPROVE', notes: 'OK Direction' }),
    });
    assert.equal(s2.status, 200);
    assert.equal(((await s2.json()) as { approval: { status: string } }).approval.status, 'APPROVED');

    const subRes = await fetch(`${base}/api/v1/production/shortages/apply-substitutions`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ date: '2026-04-06', serviceTime: MealServiceTime.LUNCH }),
    });
    assert.equal(subRes.status, 200);
  }

  // 10. All 45 Reports + WhatsApp Invoice/Program + Concurrent Stress (01, 06, 08, 09)
  {
    const catRes = await fetch(`${base}/api/v1/reports`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(catRes.status, 200);
    const { reports } = (await catRes.json()) as { reports: Array<{ id: number }> };
    assert.equal(reports.length, 45);

    const r43 = await fetch(`${base}/api/v1/reports/43`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(r43.status, 200);
    const r43Body = (await r43.json()) as { report: { reportNumber: number; title: string } };
    assert.equal(r43Body.report.reportNumber, 43);

    const custId = janitouStore.getCustomers()[0]?.id;
    if (custId) {
      const waProg = await fetch(`${base}/api/v1/customers/${custId}/send-program-whatsapp`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(waProg.status, 200);
    }

    const invId = janitouStore.getInvoices()[0]?.id;
    if (invId) {
      const waInv = await fetch(`${base}/api/v1/accounting/invoices/${invId}/send-whatsapp`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(waInv.status, 200);
    }

    // Concurrent load test (20 parallel ledger-generating payments + verify integrity)
    if (custId) {
      const burst = Array.from({ length: 20 }, (_, i) =>
        fetch(`${base}/api/v1/accounting/payments`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            customerId: custId,
            amount: 500 + i,
            paymentMethod: 'BANK_TRANSFER',
            notes: `Stress burst #${i}`,
          }),
        })
      );
      const responses = await Promise.all(burst);
      assert.ok(responses.every((r) => r.status === 201));
    }

    const verifyAfter = await fetch(`${base}/api/v1/accounting/ledger/verify`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const verifyBody = (await verifyAfter.json()) as {
      verification: { isValid: boolean; chainIntact: boolean; totalEntries: number };
    };
    assert.equal(verifyBody.verification.isValid, true);
    assert.equal(verifyBody.verification.chainIntact, true);
    assert.ok(verifyBody.verification.totalEntries >= 20);
  }

  // Cleanup store state
  janitouStore.updateAdvancedRules({
    maxPastaPerWeek: 1,
    allowSameDayFries: false,
    allowSameDayMincedMeat: false,
    saturdayMaxPrepMinutes: 45,
  });
});
