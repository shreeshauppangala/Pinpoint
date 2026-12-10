import { NextResponse, type NextRequest } from 'next/server';

const PROTECTED_PREFIXES = ['/documents', '/chat'];
const AUTH_PATHS = new Set(['/login', '/signup']);

async function hasValidSession(cookieHeader: string): Promise<boolean> {
  if (!cookieHeader) {
    return false;
  }

  const apiInternalUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
  try {
    const res = await fetch(`${apiInternalUrl}/api/auth/me`, {
      method: 'GET',
      headers: {
        cookie: cookieHeader,
      },
      cache: 'no-store',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isProtected = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  const isAuthPage = AUTH_PATHS.has(pathname);

  if (!isProtected && !isAuthPage) {
    return NextResponse.next();
  }

  const cookieHeader = request.headers.get('cookie') ?? '';
  const authenticated = await hasValidSession(cookieHeader);

  if (isProtected && !authenticated) {
    const loginUrl = new URL('/login', request.url);
    return NextResponse.redirect(loginUrl);
  }

  if (isAuthPage && authenticated) {
    const docsUrl = new URL('/documents', request.url);
    return NextResponse.redirect(docsUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/documents/:path*', '/chat/:path*', '/login', '/signup'],
};
