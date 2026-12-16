import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';

const configuredSecret = process.env.JWT_SECRET;
if (process.env.NODE_ENV === 'production' && (!configuredSecret || configuredSecret.length < 32)) {
  throw new Error('JWT_SECRET must be set to at least 32 characters in production.');
}
const secret = configuredSecret ?? randomBytes(32).toString('hex');
const tokenLifetimeSeconds = 60 * 60;

interface TokenPayload {
  sub: string;
  exp: number;
}

function sign(content: string): Buffer {
  return createHmac('sha256', secret).update(content).digest();
}

export function createAccessToken(userId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + tokenLifetimeSeconds }),
  ).toString('base64url');
  const content = `${header}.${payload}`;
  return `${content}.${sign(content).toString('base64url')}`;
}

export function verifyAccessTokenDetails(token: string): { userId: string; expiresAt: number } {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new UnauthorizedException('Invalid access token.');
  }

  try {
    const [headerPart, payloadPart, signaturePart] = parts;
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')) as { alg?: string };
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as TokenPayload;
    const expected = sign(`${headerPart}.${payloadPart}`);
    const actual = Buffer.from(signaturePart, 'base64url');

    if (
      header.alg !== 'HS256' ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected) ||
      typeof payload.sub !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      throw new UnauthorizedException('Invalid or expired access token.');
    }
    return { userId: payload.sub, expiresAt: payload.exp * 1000 };
  } catch (error) {
    if (error instanceof UnauthorizedException) {
      throw error;
    }
    throw new UnauthorizedException('Invalid access token.');
  }
}

export function verifyAccessToken(token: string): string {
  return verifyAccessTokenDetails(token).userId;
}
