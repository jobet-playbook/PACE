import { NextResponse } from "next/server"
import { auth, isAllowedEmail } from "@/auth"
import { isCronAuthorized } from "@/lib/cron-auth"

const PUBLIC_PATHS = ["/login", "/api/auth", "/api/health"]

export default auth((req) => {
  const { pathname, search } = req.nextUrl

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return NextResponse.next()
  }

  // Machine callers (Vercel cron, n8n) authenticate with CRON_SECRET instead of a Google session.
  if (isCronAuthorized(req)) {
    return NextResponse.next()
  }

  if (isAllowedEmail(req.auth?.user?.email)) {
    return NextResponse.next()
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const loginUrl = new URL("/login", req.nextUrl.origin)
  loginUrl.searchParams.set("callbackUrl", pathname + search)
  return NextResponse.redirect(loginUrl)
})

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|svg|jpg|jpeg|ico|webp)$).*)"],
}
