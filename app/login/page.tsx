import { redirect } from "next/navigation"
import { ShieldCheck } from "lucide-react"
import { auth, signIn, isAllowedEmail, ALLOWED_DOMAIN } from "@/auth"
import { Button } from "@/components/ui/button"

type LoginPageProps = {
  searchParams: Promise<{ callbackUrl?: string; error?: string }>
}

function safeCallbackUrl(url: string | undefined): string {
  // Only allow same-site relative paths to avoid open redirects.
  return url && url.startsWith("/") && !url.startsWith("//") ? url : "/"
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { callbackUrl, error } = await searchParams
  const redirectTo = safeCallbackUrl(callbackUrl)

  const session = await auth()
  if (isAllowedEmail(session?.user?.email)) redirect(redirectTo)

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm rounded-lg border border-border bg-card p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex size-10 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <ShieldCheck className="size-5" />
        </div>
        <h1 className="text-lg font-bold text-foreground tracking-tight">PACE Dashboard</h1>
        <p className="mt-1 text-sm text-muted-foreground">Sign in with your @{ALLOWED_DOMAIN} Google account</p>

        {error && (
          <p className="mt-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error === "AccessDenied"
              ? `Access is limited to @${ALLOWED_DOMAIN} accounts.`
              : "Sign-in failed. Please try again."}
          </p>
        )}

        <form
          className="mt-6"
          action={async () => {
            "use server"
            await signIn("google", { redirectTo })
          }}
        >
          <Button type="submit" className="w-full">
            Continue with Google
          </Button>
        </form>
      </div>
    </main>
  )
}
