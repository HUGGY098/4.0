import React, { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { supabase } from "../lib/supabase";

async function checkAdmin() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) return false;

  const response = await fetch("/api/canvas-schools", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.access_token}`
    },
    body: JSON.stringify({ action: "admin_status" })
  });

  if (!response.ok) return false;
  const result = await response.json();
  return result.isAdmin === true;
}

export default function AdminProtectedRoute({ children }) {
  const [status, setStatus] = useState("checking");

  useEffect(() => {
    let active = true;
    checkAdmin()
      .then(isAdmin => { if (active) setStatus(isAdmin ? "allowed" : "denied"); })
      .catch(() => { if (active) setStatus("denied"); });
    return () => { active = false; };
  }, []);

  if (status === "checking") {
    return <div className="min-h-screen flex items-center justify-center text-muted-foreground">Verifying admin access...</div>;
  }

  if (status !== "allowed") return <Navigate to="/admin/login" replace />;
  return children;
}
