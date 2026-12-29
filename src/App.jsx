import React from "react";
import { BrowserRouter as Router, Route, Routes } from "react-router-dom";

import { AuthProvider } from "./lib/AuthContext";
import ProtectedRoute from "./components/ProtectedRoute";
import PageNotFound from "./lib/PageNotFound";

import Home from "./pages/home";
import Schedule from "./pages/schedule";
import Chat from "./pages/chat";
import Memory from "./pages/memory";
import CanvasSchool from "./pages/canvas";
import CanvasLearning from "./pages/canvas-learning";
import AdminSchools from "./pages/admin-schools";
import AdminLogin from "./pages/admin-login";
import AdminProtectedRoute from "./components/AdminProtectedRoute";

import Login from "./pages/Login";
import Register from "./pages/register";
import GoogleSync from "./pages/google-sync";
import Layout from "./components/Layout";

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/admin/login" element={<AdminLogin />} />
      <Route path="/admin/schools" element={<AdminProtectedRoute><AdminSchools /></AdminProtectedRoute>} />
      <Route path="/register" element={<Register />} />
      <Route path="/google-sync" element={<ProtectedRoute><GoogleSync /></ProtectedRoute>} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Home />} />
        <Route path="schedule" element={<Schedule />} />
        <Route path="chat" element={<Chat />} />
        <Route path="memory" element={<Memory />} />
        <Route path="canvas" element={<CanvasSchool />} />
        <Route path="learning" element={<CanvasLearning />} />
      </Route>
      <Route path="*" element={<PageNotFound />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Router>
        <AppRoutes />
      </Router>
    </AuthProvider>
  );
}
