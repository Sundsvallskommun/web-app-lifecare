import 'reflect-metadata';
import request from 'supertest';
import session from 'express-session';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import App from '@/app';
import { IndexController } from '@controllers/index.controller';
import { livenessHandler } from '@/routes/liveness.route';

describe('livenessHandler', () => {
  it('responds 200 without consulting any dependency', () => {
    const json = vi.fn();
    const status = vi.fn();
    const res = { json, status } as unknown as Response;
    status.mockReturnValue(res);

    livenessHandler({} as Request, res);

    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ status: 'OK' });
  });
});

describe('GET /health', () => {
  it('is served outside BASE_URL_PREFIX without a session', async () => {
    const app = new App([IndexController], new session.MemoryStore());

    const response = await request(app.getServer()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'OK' });
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});
