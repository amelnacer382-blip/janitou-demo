import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { handleRequest } from '../src/router.js';

test('Staff authentication and role permissions', async (t) => {
  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  server.listen(0, '127.0.0.1', () => onListening());
  await listening;
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const login = async (email: string, password: string) => {
    const res = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const body: unknown = await res.json();
    let token: string | undefined;
    if (body && typeof body === 'object' && 'token' in body && typeof body.token === 'string') {
      token = body.token;
    }
    return { res, body, token };
  };

  // unauthenticated access to manager routes is rejected
  {
    const res = await fetch(`${base}/api/v1/simple/dishes`);
    assert.equal(res.status, 401);
  }

  // invalid credentials are rejected
  {
    const { res } = await login('admin@janitou.dz', 'wrong-password');
    assert.equal(res.status, 401);
  }

  // admin can access manager routes
  {
    const { res, token } = await login('admin@janitou.dz', 'Admin@2026');
    assert.equal(res.status, 200);
    assert.ok(token);
    const dishes = await fetch(`${base}/api/v1/simple/dishes`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(dishes.status, 200);
    const clients = await fetch(`${base}/api/v1/simple/clients`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(clients.status, 200);
  }

  // chef is blocked from settings and client administration
  {
    const { res, token } = await login('chef@janitou.dz', 'Chef@2026');
    assert.equal(res.status, 200);
    assert.ok(token);

    const dishes = await fetch(`${base}/api/v1/simple/dishes`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(dishes.status, 200);

    const settings = await fetch(`${base}/api/v1/simple/settings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(settings.status, 403);

    const clients = await fetch(`${base}/api/v1/simple/clients`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(clients.status, 403);
  }

  // logout invalidates the session
  {
    const { token } = await login('ops@janitou.dz', 'Ops@2026');
    assert.ok(token);
    const me = await fetch(`${base}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(me.status, 200);

    const logout = await fetch(`${base}/api/v1/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(logout.status, 200);

    const after = await fetch(`${base}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(after.status, 401);
  }

  // customer app routes do not accept a staff session
  {
    const { token } = await login('admin@janitou.dz', 'Admin@2026');
    assert.ok(token);
    const res = await fetch(`${base}/api/v1/client/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 401);
  }

  // staff self-signup creates an inactive account awaiting admin activation (never ADMIN)
  {
    const email = `signup-${Date.now()}@janitou.dz`;
    const reg = await fetch(`${base}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Nouveau Membre',
        email,
        phone: '0555 88 77 66',
        role: 'ADMIN',
        password: 'StaffUser@2026',
      }),
    });
    assert.equal(reg.status, 201);
    const regBody = (await reg.json()) as {
      registered: boolean;
      pendingApproval: boolean;
      user: { id: string; role: string; isActive: boolean };
    };
    assert.equal(regBody.registered, true);
    assert.equal(regBody.pendingApproval, true);
    assert.equal(regBody.user.isActive, false);
    assert.notEqual(regBody.user.role, 'ADMIN');

    // Cannot log in before admin activates account
    const beforeApproval = await login(email, 'StaffUser@2026');
    assert.equal(beforeApproval.res.status, 401);

    // Admin activates account
    const { token: adminToken } = await login('admin@janitou.dz', 'Admin@2026');
    assert.ok(adminToken);
    const activateRes = await fetch(`${base}/api/v1/simple/users/${regBody.user.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
        'X-Reauth-Password': 'Admin@2026',
      },
      body: JSON.stringify({ isActive: true }),
    });
    assert.equal(activateRes.status, 200);

    const afterApproval = await login(email, 'StaffUser@2026');
    assert.equal(afterApproval.res.status, 200);
    assert.ok(afterApproval.token);
  }
});
