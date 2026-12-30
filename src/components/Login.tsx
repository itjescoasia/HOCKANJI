import React, { useState } from 'react';
import { auth, db, googleProvider } from '../lib/firebase';
import {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile
} from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import { Eye, EyeOff, User, Lock } from 'lucide-react';
import {
  resolveAuthIdentifier,
  mapFirebaseAuthError
} from '../utils/authIdentity';
import loginShojiImg from '../assets/images/login_shoji_lantern_1798535923596.jpg';

export default function Login() {
  const [isLogin, setIsLogin] = useState(true);
  const [identifier, setIdentifier] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const switchMode = (loginMode: boolean) => {
    setIsLogin(loginMode);
    setError('');
    setConfirmPassword('');
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const resolved = resolveAuthIdentifier(identifier);
    if (resolved.validationError) {
      setError(resolved.validationError);
      return;
    }

    if (!password || password.length < 6) {
      setError('Mật khẩu phải có ít nhất 6 ký tự.');
      return;
    }

    if (!isLogin && password !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }

    setLoading(true);
    try {
      if (isLogin) {
        await signInWithEmailAndPassword(auth, resolved.authEmail, password);
      } else {
        const cred = await createUserWithEmailAndPassword(auth, resolved.authEmail, password);
        const finalDisplayName =
          displayName.trim() ||
          resolved.username ||
          resolved.authEmail.split('@')[0] ||
          'Học viên';

        try {
          await updateProfile(cred.user, { displayName: finalDisplayName });
        } catch (profileErr) {
          console.warn('Could not update auth displayName:', profileErr);
        }

        try {
          const now = Date.now();
          await setDoc(
            doc(db, 'users', cred.user.uid),
            {
              uid: cred.user.uid,
              id: cred.user.uid,
              ...(resolved.username ? { username: resolved.username } : {}),
              email: resolved.isUsername ? '' : resolved.authEmail,
              displayName: finalDisplayName,
              role: 'user',
              createdAt: now,
              updatedAt: now
            },
            { merge: true }
          );
        } catch (docErr) {
          console.warn('Could not write initial user profile on signup:', docErr);
        }
      }
    } catch (err: any) {
      setError(mapFirebaseAuthError(err, resolved.isUsername));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError('');
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: any) {
      if (err.code !== 'auth/popup-closed-by-user') {
        setError(
          `Đăng nhập Google thất bại: ${err.message}. Nếu bạn đang xem trước ứng dụng, hãy thử mở ở thẻ (tab) mới hoặc dùng tài khoản Username/Mật khẩu.`
        );
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen-ios pt-safe pb-safe bg-theme-base text-theme-primary font-sans flex items-center justify-center p-4 sm:p-6 lg:p-10">
      <div className="w-full max-w-4xl bg-theme-panel border border-theme-subtle rounded-2xl shadow-sm overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Left: Serene Japanese Study Visual */}
        <div className="hidden lg:block lg:col-span-5 relative bg-theme-base-alt overflow-hidden">
          <img
            src={loginShojiImg}
            alt="Góc học tiếng Nhật yên tĩnh bên cửa shoji và sổ giấy Washi"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/10" />
          <div className="absolute inset-x-0 bottom-0 p-7 text-white">
            <div className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-[#b42318] font-serif text-xl font-bold mb-4 shadow-md">
              漢
            </div>
            <h2 className="text-2xl font-serif font-semibold leading-snug text-balance">
              Mỗi ngày một chút, Kanji tự khắc ghi sâu.
            </h2>
            <p className="text-sm text-white/80 mt-2 leading-relaxed">
              Ôn tập ngắt quãng khoa học, theo dõi chuỗi ngày học và giữ nhịp tiếng Nhật nhẹ nhàng.
            </p>
          </div>
        </div>

        {/* Right: Clean Auth Form */}
        <div className="lg:col-span-7 p-6 sm:p-8 lg:p-10 flex flex-col justify-center">
          <div className="mb-6">
            <div className="flex items-center gap-3 mb-2">
              <div className="lg:hidden w-10 h-10 rounded-lg bg-[#b42318] text-white flex items-center justify-center font-serif text-xl font-bold shrink-0">
                漢
              </div>
              <div>
                <h1 className="text-2xl font-serif font-bold tracking-wide text-theme-primary">
                  Kanji Flow
                </h1>
                <p className="text-xs text-theme-muted mt-0.5">
                  Không gian học tiếng Nhật cá nhân
                </p>
              </div>
            </div>
          </div>

          {/* Mode Switcher */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-theme-base-alt rounded-lg mb-5">
            <button
              type="button"
              onClick={() => switchMode(true)}
              className={`py-2.5 text-sm font-semibold rounded-md transition-colors cursor-pointer ${
                isLogin
                  ? 'bg-theme-panel text-theme-primary shadow-xs'
                  : 'text-theme-muted hover:text-theme-primary'
              }`}
            >
              Đăng nhập
            </button>
            <button
              type="button"
              onClick={() => switchMode(false)}
              className={`py-2.5 text-sm font-semibold rounded-md transition-colors cursor-pointer ${
                !isLogin
                  ? 'bg-theme-panel text-theme-primary shadow-xs'
                  : 'text-theme-muted hover:text-theme-primary'
              }`}
            >
              Đăng ký nhanh
            </button>
          </div>

          {!isLogin && (
            <p className="mb-4 px-3.5 py-2.5 rounded-lg bg-theme-base-alt text-xs text-theme-muted leading-relaxed">
              Không bắt buộc email — bạn chỉ cần tạo <strong className="text-theme-primary font-semibold">tên đăng nhập</strong> và <strong className="text-theme-primary font-semibold">mật khẩu</strong> để bắt đầu.
            </p>
          )}

          {error && (
            <div className="bg-red-500/10 border border-red-500/35 text-red-700 dark:text-red-300 p-3 text-xs sm:text-sm mb-5 rounded-lg leading-relaxed">
              {error}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="flex flex-col gap-4">
            <div>
              <label
                htmlFor="auth-identifier"
                className="block text-xs font-semibold text-theme-primary mb-1.5"
              >
                {isLogin ? 'Tên đăng nhập hoặc Email' : 'Tên đăng nhập'}
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-theme-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-identifier"
                  type="text"
                  required
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm rounded-lg"
                  placeholder={isLogin ? 'vd: minhanh2026 hoặc email' : 'vd: minhanh2026'}
                />
              </div>
              {!isLogin && (
                <p className="mt-1 text-xs text-theme-muted">
                  3–32 ký tự không dấu (a–z), số (0–9), hoặc dấu . _ -
                </p>
              )}
            </div>

            {!isLogin && (
              <div>
                <label
                  htmlFor="auth-display-name"
                  className="block text-xs font-semibold text-theme-primary mb-1.5"
                >
                  Tên hiển thị (không bắt buộc)
                </label>
                <input
                  id="auth-display-name"
                  type="text"
                  autoComplete="nickname"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-4 py-2.5 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm rounded-lg"
                  placeholder="vd: Minh Anh"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-password"
                className="block text-xs font-semibold text-theme-primary mb-1.5"
              >
                Mật khẩu
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-theme-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  autoComplete={isLogin ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-10 pr-11 py-2.5 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm rounded-lg"
                  placeholder="Ít nhất 6 ký tự"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-theme-muted hover:text-theme-primary cursor-pointer rounded-md"
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {!isLogin && (
              <div>
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-xs font-semibold text-theme-primary mb-1.5"
                >
                  Xác nhận mật khẩu
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-theme-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="auth-confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full pl-10 pr-4 py-2.5 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm rounded-lg"
                    placeholder="Nhập lại mật khẩu"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[44px] bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-semibold py-2.5 px-4 mt-1 transition-colors text-sm rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {loading
                ? 'Đang xử lý...'
                : isLogin
                  ? 'Vào bàn học'
                  : 'Tạo tài khoản'}
            </button>
          </form>

          <div className="flex items-center gap-4 my-5">
            <div className="flex-1 h-px bg-theme-subtle" />
            <span className="text-xs text-theme-muted">hoặc</span>
            <div className="flex-1 h-px bg-theme-subtle" />
          </div>

          <button
            type="button"
            onClick={handleGoogleLogin}
            disabled={loading}
            className="w-full min-h-[44px] bg-theme-base hover:bg-theme-hover text-theme-primary border border-theme-subtle font-semibold py-2.5 px-4 transition-colors text-sm rounded-lg flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
            </svg>
            <span>Tiếp tục với Google</span>
          </button>

          <div className="mt-5 text-center">
            <button
              type="button"
              onClick={() => switchMode(!isLogin)}
              className="text-xs font-semibold text-theme-accent hover:underline cursor-pointer"
            >
              {isLogin
                ? 'Chưa có tài khoản? Tạo tài khoản ngay'
                : 'Đã có tài khoản? Quay lại đăng nhập'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
