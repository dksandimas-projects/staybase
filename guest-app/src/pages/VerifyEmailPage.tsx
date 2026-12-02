import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import { applyActionCode } from "firebase/auth";
import { Mail, CheckCircle2, AlertCircle, Loader2 } from "lucide-react";
import config from "@config";
import { scaleIn } from "@spark-inn/shared";
import { auth } from "../firebase/config";
import { brandAsset } from "../utils/brand";
import { PrimaryButton } from "../components/PrimaryButton";
import { GhostButton } from "../components/GhostButton";
import { useGuestAuth } from "../context/GuestAuthContext";

const PENDING_VERIFICATION_KEY = "sparkinn.pendingEmailVerification";

type VerifyState =
  | "ready"
  | "verifying"
  | "success"
  | "already-verified"
  | "error";

/**
 * Scanner-safe email verification confirmation page (`/verify-email?oobCode=...`).
 *
 * Email security scanners (Microsoft Defender Safe Links, Proofpoint, Mimecast,
 * link previewers) pre-fetch URLs on delivery. Firebase's hosted `/__/auth/action`
 * page auto-consumes the single-use `oobCode` on GET page load, which leaves the
 * real guest staring at "expired or already used" the moment they click the link.
 *
 * This page intentionally does NOT call `applyActionCode` on mount — verification
 * only runs when the guest explicitly clicks the confirmation button.
 */
export function VerifyEmailPage() {
  const navigate = useNavigate();
  const shouldReduceMotion = useReducedMotion();
  const [searchParams] = useSearchParams();
  const { user, refreshAuthUser, resendVerification } = useGuestAuth();

  const oobCode = searchParams.get("oobCode")?.trim() || "";
  const isAlreadyVerifiedSession = user?.emailVerified === true;

  const [state, setState] = useState<VerifyState>(() => {
    if (oobCode) return "ready";
    return isAlreadyVerifiedSession ? "already-verified" : "ready";
  });
  const [errorMsg, setErrorMsg] = useState("");
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [resendError, setResendError] = useState("");

  const handleConfirmVerify = async () => {
    if (!oobCode) return;
    setState("verifying");
    setErrorMsg("");

    try {
      await applyActionCode(auth, oobCode);

      // Remember the verification for cross-device / delayed sign-in so
      // GuestAuthContext links past bookings on the next signed-in render.
      try {
        window.localStorage.setItem(PENDING_VERIFICATION_KEY, "1");
      } catch {
        // Blocked storage must not break verification.
      }

      // Strip the one-time code from the address bar so a reload does not replay it.
      window.history.replaceState({}, document.title, window.location.pathname);

      if (auth.currentUser) {
        await refreshAuthUser();
      }

      setState("success");
    } catch (err: any) {
      // If the user is already signed in and their address was already verified
      // (e.g. they clicked twice or verified on another device), treat it as
      // verified rather than showing a confusing "expired" error.
      if (auth.currentUser) {
        try {
          await refreshAuthUser();
          if (auth.currentUser?.emailVerified === true) {
            window.history.replaceState({}, document.title, window.location.pathname);
            setState("already-verified");
            return;
          }
        } catch {
          // Ignore refresh failure and surface the original verification error below.
        }
      }

      const code = err?.code || "";
      if (code === "auth/expired-action-code" || code === "auth/invalid-action-code") {
        setErrorMsg("This verification link has expired or has already been used.");
      } else {
        setErrorMsg("We couldn't verify your email right now. Please try again or request a new link.");
      }
      setState("error");
    }
  };

  const handleResend = async () => {
    setResendState("sending");
    setResendError("");
    try {
      await resendVerification();
      setResendState("sent");
    } catch (err: any) {
      setResendState("error");
      if (err?.code === "auth/too-many-requests") {
        setResendError("Please wait a minute before resending.");
      } else {
        setResendError(err?.message || "Could not resend the verification email.");
      }
    }
  };

  const effectiveState: VerifyState =
    state === "ready" && !oobCode && isAlreadyVerifiedSession
      ? "already-verified"
      : state;

  return (
    <main className="min-h-screen bg-gray-50 flex flex-col justify-center items-center px-4 py-12 font-body">
      <motion.div
        variants={scaleIn}
        initial={shouldReduceMotion ? false : "hidden"}
        animate="visible"
        className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8"
      >
        <div className="text-center mb-6">
          <img
            src={brandAsset(config.logos.navbar)}
            alt={config.brandName}
            className="mx-auto h-10 w-auto mb-4"
          />

          {effectiveState === "success" || effectiveState === "already-verified" ? (
            <>
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-green-50 text-green-600">
                <CheckCircle2 size={24} aria-hidden="true" />
              </div>
              <h1 className="font-heading text-2xl text-gray-950">
                {effectiveState === "already-verified" ? "Email already verified" : "Email verified!"}
              </h1>
              <p className="mt-2 text-sm text-gray-600 leading-relaxed">
                Your email address is confirmed for {config.rewardsName}. Your past bookings and member perks are ready.
              </p>
            </>
          ) : effectiveState === "error" ? (
            <>
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
                <AlertCircle size={24} aria-hidden="true" />
              </div>
              <h1 className="font-heading text-2xl text-gray-950">Verification link expired</h1>
              <p className="mt-2 text-sm text-gray-600 leading-relaxed">{errorMsg}</p>
            </>
          ) : !oobCode ? (
            <>
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-amber-700">
                <Mail size={24} aria-hidden="true" />
              </div>
              <h1 className="font-heading text-2xl text-gray-950">Missing verification link</h1>
              <p className="mt-2 text-sm text-gray-600 leading-relaxed">
                Open the verification link from your email inbox, or sign in to request a new verification email.
              </p>
            </>
          ) : (
            <>
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary-light/40 text-primary">
                <Mail size={24} aria-hidden="true" />
              </div>
              <h1 className="font-heading text-2xl text-gray-950">Verify your email address</h1>
              <p className="mt-2 text-sm text-gray-600 leading-relaxed">
                Confirm your email address to activate your {config.rewardsName} account and link your past stays at {config.brandName}.
              </p>
            </>
          )}
        </div>

        {(effectiveState === "ready" || effectiveState === "verifying") && oobCode && (
          <PrimaryButton
            type="button"
            onClick={handleConfirmVerify}
            disabled={effectiveState === "verifying"}
            className="w-full min-h-[44px] flex items-center justify-center gap-2"
          >
            {effectiveState === "verifying" && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
            {effectiveState === "verifying" ? "Verifying..." : "Verify Email Address"}
          </PrimaryButton>
        )}

        {(effectiveState === "success" || effectiveState === "already-verified") && (
          <div className="space-y-3">
            {user ? (
              <PrimaryButton
                type="button"
                onClick={() => navigate("/account/profile")}
                className="w-full min-h-[44px]"
              >
                Go to My Profile
              </PrimaryButton>
            ) : (
              <>
                <PrimaryButton
                  type="button"
                  onClick={() => navigate("/signin")}
                  className="w-full min-h-[44px]"
                >
                  Sign In to Your Account
                </PrimaryButton>
                <p className="text-center text-xs text-gray-500 leading-relaxed">
                  Already signed in on another device? Return to that tab and tap &ldquo;I already verified&rdquo;.
                </p>
              </>
            )}
          </div>
        )}

        {effectiveState === "error" && (
          <div className="space-y-3">
            {user && !user.emailVerified ? (
              <>
                {resendState === "sent" && (
                  <p className="flex items-center justify-center gap-1.5 rounded-lg bg-green-50 border border-green-200 p-3 text-xs font-semibold text-green-700">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    New verification email sent — check your inbox.
                  </p>
                )}
                {resendState === "error" && resendError && (
                  <p className="rounded-lg bg-red-50 border border-red-200 p-3 text-xs text-red-700">
                    {resendError}
                  </p>
                )}
                <PrimaryButton
                  type="button"
                  onClick={handleResend}
                  disabled={resendState === "sending" || resendState === "sent"}
                  className="w-full min-h-[44px] flex items-center justify-center gap-2"
                >
                  {resendState === "sending" && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
                  {resendState === "sent" ? "Verification Email Sent" : "Resend Verification Email"}
                </PrimaryButton>
                <GhostButton
                  type="button"
                  onClick={() => navigate("/account/profile")}
                  className="w-full min-h-[44px]"
                >
                  Back to My Profile
                </GhostButton>
              </>
            ) : (
              <PrimaryButton
                type="button"
                onClick={() => navigate(user ? "/account/profile" : "/signin")}
                className="w-full min-h-[44px]"
              >
                {user ? "Go to My Profile" : "Sign In to Request a New Link"}
              </PrimaryButton>
            )}
          </div>
        )}

        {effectiveState === "ready" && !oobCode && (
          <div className="space-y-3">
            <PrimaryButton
              type="button"
              onClick={() => navigate(user ? "/account/profile" : "/signin")}
              className="w-full min-h-[44px]"
            >
              {user ? "Go to My Profile" : "Sign In"}
            </PrimaryButton>
          </div>
        )}

        <p className="mt-6 text-center text-xs text-gray-500">
          <Link to="/" className="font-semibold text-primary hover:underline">
            Return to {config.brandName}
          </Link>
        </p>
      </motion.div>
    </main>
  );
}

export default VerifyEmailPage;
