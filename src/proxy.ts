import { NextResponse, type NextRequest } from "next/server";

// Cheap gate: anonymous requests go to /login. The session itself is verified against the
// database by every page and action (getViewer / requireViewer).
export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path.startsWith("/login") || path.startsWith("/api/health")) return NextResponse.next();
  if (!request.cookies.get("os_session")) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|ico)$).*)"] };
