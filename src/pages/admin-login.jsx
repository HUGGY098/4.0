import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { ShieldCheck, Loader2 } from "lucide-react";
import AuthLayout from "../components/AuthLayout";

async function verifyAdmin(accessToken) {
  const response = await fetch("/api/canvas-schools", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({ action: "admin_status" })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Could not verify admin access.");
  return result.isAdmin === true;
}

export default function AdminLogin() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const login = async event => {
    event.preventDefault();
    setError("");
    setLoading(true);

    try {
      const { data, error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      if (signInError) throw signInError;
      if (!data.session?.access_token) throw new Error("No sign-in session was created.");

      const allowed = await verifyAdmin(data.session.access_token);
      if (!allowed) {
        await supabase.auth.signOut();
        throw new Error("This account is not pre-approved for 4.0 administration.");
      }

      navigate("/admin/schools", { replace: true });
    } catch (err) {
      setError(err.message || "Admin sign-in failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      icon={ShieldCheck}
      title="4.0 Admin sign in"
      subtitle="Restricted access for pre-approved administrators only."
      footer={<>Not an administrator? <Link to="/">Return to 4.0</Link></>}
    >
      {error && <div role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
      <form onSubmit={login} className="space-y-4">
        <div>
          <Label htmlFor="admin-email">Admin email</Label>
          <Input id="admin-email" type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required />
        </div>
        <div>
          <Label htmlFor="admin-password">Password</Label>
          <Input id="admin-password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required />
        </div>
        <Button type="submit" className="w-full h-12" disabled={loading}>
          {loading ? <Loader2 className="animate-spin" /> : "Sign in to admin"}
        </Button>
      </form>
      <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
        Accounts cannot be created here. An administrator account must already exist in 4.0 and be explicitly approved by the system owner.
      </p>
    </AuthLayout>
  );
}
