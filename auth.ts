import NextAuth from "next-auth"
import Google from "next-auth/providers/google"

export const ALLOWED_DOMAIN = "callplaybook.com"

export function isAllowedEmail(email: string | null | undefined): boolean {
  return !!email && email.toLowerCase().endsWith(`@${ALLOWED_DOMAIN}`)
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Google({
      // `hd` only filters the Google account picker — the real check is in signIn below.
      authorization: { params: { hd: ALLOWED_DOMAIN, prompt: "select_account" } },
    }),
  ],
  pages: {
    signIn: "/login",
    error: "/login",
  },
  callbacks: {
    signIn({ account, profile }) {
      if (account?.provider !== "google" || !profile) return false
      return profile.email_verified === true && profile.hd === ALLOWED_DOMAIN && isAllowedEmail(profile.email)
    },
  },
})
