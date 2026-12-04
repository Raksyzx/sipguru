import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, Mail, Shield, Eye, EyeOff, Lock, AlertCircle, CheckCircle, X } from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import api from "../lib/api";

interface ForgotPasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const ForgotPasswordModal: React.FC<ForgotPasswordModalProps> = ({ isOpen, onClose }) => {
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setIsLoading(true);

    try {
      await api.post("/auth/forgot-password", { email });
      setIsSuccess(true);
    } catch (err: any) {
      setError(err.response?.data?.detail || "Gagal mengirim permintaan reset password");
    } finally {
      setIsLoading(false);
    }
  };

  const handleClose = () => {
    setEmail("");
    setError("");
    setIsSuccess(false);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-stone-900 rounded-2xl shadow-2xl max-w-md w-full p-6 animate-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
            Lupa Password
          </h2>
          <button
            onClick={handleClose}
            className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {isSuccess ? (
          <div className="text-center py-8">
            <div className="w-16 h-16 bg-emerald-100 dark:bg-emerald-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
              <CheckCircle className="w-8 h-8 text-emerald-600 dark:text-emerald-400" />
            </div>
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
              Permintaan Terkirim!
            </h3>
            <p className="text-gray-600 dark:text-gray-400 text-sm mb-6">
              Admin akan menerima notifikasi email dan akan menghubungi Anda untuk reset password.
            </p>
            <button
              onClick={handleClose}
              className="btn-primary w-full py-2.5"
            >
              Tutup
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="p-4 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 rounded-xl">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                <p className="text-sm text-amber-700 dark:text-amber-300">
                  <strong>Catatan:</strong> Reset password harus melalui admin. 
                  Admin akan menghubungi Anda melalui email setelah permintaan ini dikirim.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Email Anda
              </label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-11 pr-3 py-2.5 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-stone-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
                  placeholder="guru@example.com"
                  required
                  disabled={isLoading}
                />
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-800/50">
                <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
              </div>
            )}

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={handleClose}
                disabled={isLoading}
                className="flex-1 py-2.5 border border-gray-300 dark:border-gray-700 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-stone-800 transition-colors disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isLoading}
                className="flex-1 py-2.5 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Mengirim...
                  </>
                ) : (
                  "Kirim Permintaan"
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

const LoginPage = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [showErrorPopup, setShowErrorPopup] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (!email || !password) {
      setError("Email dan password harus diisi");
      return;
    }

    setIsLoading(true);

    try {
      const { data } = await api.post("/auth/login", { email, password });

      let name = email.split("@")[0];
      try {
        const profile = await api.get("/teacher/profile", {
          headers: { Authorization: `Bearer ${data.access_token}` },
        });
        if (profile.data?.user?.name) name = profile.data.user.name;
      } catch {
        // fall back to email prefix
      }

      login(
        { id: data.user_id, email: email, name, role: data.role },
        data.access_token,
        data.refresh_token
      );

      if (data.role === "admin") {
        navigate("/admin/dashboard");
      } else {
        navigate("/teacher/dashboard");
      }
    } catch (err: unknown) {
      const axiosErr = err as {
        response?: { status?: number; data?: { detail?: string } };
        message?: string;
      };
      const status = axiosErr.response?.status;
      const detail = axiosErr.response?.data?.detail;

      // Map common failures to user-friendly Indonesian messages.
      // A raw "Not Found" (404) here means the request never reached a real
      // API route (misconfigured VITE_API_URL / baseURL without "/api").
      if (status === 404) {
        setError(
          "Endpoint login tidak ditemukan (404). Periksa konfigurasi VITE_API_URL — URL API harus mengarah ke backend dengan akhiran /api."
        );
      } else if (status === 401) {
        setError("Email atau password salah.");
        setShowErrorPopup(true);
        window.setTimeout(() => setShowErrorPopup(false), 5000);
      } else if (!axiosErr.response) {
        setError("Tidak dapat terhubung ke server. Pastikan backend berjalan dan periksa koneksi jaringan.");
        setShowErrorPopup(true);
        window.setTimeout(() => setShowErrorPopup(false), 5000);
      } else {
        setError(detail || "Terjadi kesalahan. Silakan coba lagi.");
        setShowErrorPopup(true);
        window.setTimeout(() => setShowErrorPopup(false), 5000);
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen min-h-[100svh] bg-gradient-to-br from-emerald-50 to-stone-50 dark:from-stone-950 dark:to-emerald-950/20 flex items-center justify-center px-3 py-6 sm:px-5 sm:py-10 lg:px-8">
      <div className="w-full max-w-md animate-in fade-in duration-500">
        {/* Error Popup */}
        {showErrorPopup && error && (
          <div className="fixed top-0 left-0 right-0 z-50 flex justify-center pointer-events-none">
            <div className="mx-4 mt-4 p-4 rounded-xl bg-red-900/90 dark:bg-red-950/90 border-2 border-red-700 dark:border-red-600 shadow-2xl animate-in slide-in-from-top-8 duration-300 pointer-events-auto max-w-md w-full">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-6 h-6 text-red-300 dark:text-red-400 flex-shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-red-100 dark:text-red-200">
                    Login Gagal
                  </p>
                  <p className="text-sm text-red-200 dark:text-red-300 mt-1">
                    {error}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowErrorPopup(false)}
                  className="p-1 text-red-300 hover:text-red-100 dark:hover:text-red-200 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Brand Header */}
        <div className="mb-6 space-y-2 text-center sm:mb-8 sm:space-y-3">
          <div className="inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-tr from-emerald-600 to-emerald-500 shadow-[0_10px_30px_rgba(16,185,129,0.3)] dark:shadow-[0_10px_30px_rgba(16,185,129,0.4)] sm:h-16 sm:w-16">
            <Shield className="h-7 w-7 text-white sm:h-8 sm:w-8" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-gray-900 dark:text-white sm:text-4xl">
            SIPGURU
          </h1>
          <p className="text-sm text-gray-600 dark:text-gray-400 sm:text-base">
            Sistem Presensi Guru Terpercaya
          </p>
        </div>

        {/* Glass Card */}
        <div className="glass-card w-full space-y-4 p-4 sm:space-y-5 sm:p-6 md:space-y-6 md:p-8">
        <form onSubmit={handleSubmit} className="space-y-4 sm:space-y-5 md:space-y-6">
          <div className="space-y-2">
            <label className="label-field">
              Alamat Email
            </label>
            <div className="relative">
              <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="input-field pl-11"
                placeholder="admin@sipguru.com"
                disabled={isLoading}
              />
            </div>
          </div>

          <div className="space-y-2">
            <label className="label-field">
              Password
            </label>
            <div className="relative">
              <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-field pl-11 pr-11"
                placeholder="••••••••"
                disabled={isLoading}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-4 top-1/2 -translate-y-1/2 p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors"
                disabled={isLoading}
              >
                {showPassword ? (
                  <EyeOff className="w-5 h-5" />
                ) : (
                  <Eye className="w-5 h-5" />
                )}
              </button>
            </div>
            <div className="text-right">
              <button
                type="button"
                onClick={() => setShowForgotPassword(true)}
                className="text-sm text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300 font-medium transition-colors"
              >
                Lupa Password?
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="btn-primary w-full py-3.5 text-base sm:py-4 sm:text-lg tracking-wide"
          >
            {isLoading ? (
              <span className="flex items-center justify-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin" />
                Memproses...
              </span>
            ) : (
              "Masuk ke Akun"
            )}
          </button>
        </form>

        <div className="pt-4 border-t border-gray-100 dark:border-gray-800">
          <p className="text-center text-sm text-gray-600 dark:text-gray-400">
            Belum punya akun?{" "}
            <a href="#" className="text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300 font-semibold transition-colors">
              Hubungi admin
            </a>
          </p>
        </div>
        </div>

        <p className="text-center text-xs text-gray-500 dark:text-gray-500 mt-6">
          Aman dan Terenkripsi
        </p>
      </div>

      {/* Forgot Password Modal */}
      <ForgotPasswordModal
        isOpen={showForgotPassword}
        onClose={() => setShowForgotPassword(false)}
      />
    </div>
  );
};

export default LoginPage;
