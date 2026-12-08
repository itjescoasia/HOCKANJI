import { UserProfile } from '../types';

export const SYNTHETIC_EMAIL_DOMAIN = 'kanjiflow.local';

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

export function isSyntheticAuthEmail(email?: string | null): boolean {
  if (!email) return false;
  return email.trim().toLowerCase().endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`);
}

export function extractUsernameFromEmail(email?: string | null): string {
  if (!email) return '';
  const trimmed = email.trim().toLowerCase();
  if (!trimmed.endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`)) return '';
  return trimmed.slice(0, -(`@${SYNTHETIC_EMAIL_DOMAIN}`.length));
}

export function validateUsername(raw: string): string | null {
  const username = normalizeUsername(raw);
  if (!username) {
    return 'Vui lòng nhập tên đăng nhập (username).';
  }
  if (username.length < 3 || username.length > 32) {
    return 'Tên đăng nhập phải có từ 3 đến 32 ký tự.';
  }
  if (!/^[a-z0-9]/.test(username) || !/[a-z0-9]$/.test(username)) {
    return 'Tên đăng nhập phải bắt đầu và kết thúc bằng chữ cái không dấu hoặc số.';
  }
  if (!/^[a-z0-9._-]+$/.test(username)) {
    return 'Tên đăng nhập chỉ được chứa chữ cái không dấu (a-z), số (0-9) và ký tự . _ - (không khoảng trắng).';
  }
  if (username.includes('..')) {
    return 'Tên đăng nhập không được chứa hai dấu chấm liên tiếp.';
  }
  return null;
}

export interface ResolvedAuthIdentifier {
  authEmail: string;
  isUsername: boolean;
  username?: string;
  validationError?: string;
}

export function resolveAuthIdentifier(rawIdentifier: string): ResolvedAuthIdentifier {
  const trimmed = rawIdentifier.trim();
  if (!trimmed) {
    return {
      authEmail: '',
      isUsername: true,
      validationError: 'Vui lòng nhập tên đăng nhập hoặc email.',
    };
  }

  // Starts with @ and has no other @ -> handle-style username (e.g. @minhanh)
  if (trimmed.startsWith('@') && trimmed.indexOf('@', 1) === -1) {
    const username = normalizeUsername(trimmed);
    const err = validateUsername(username);
    return {
      authEmail: `${username}@${SYNTHETIC_EMAIL_DOMAIN}`,
      isUsername: true,
      username,
      validationError: err || undefined,
    };
  }

  // Contains @ -> either synthetic @kanjiflow.local or real email
  if (trimmed.includes('@')) {
    const lower = trimmed.toLowerCase();
    if (isSyntheticAuthEmail(lower)) {
      const username = extractUsernameFromEmail(lower);
      const err = validateUsername(username);
      return {
        authEmail: lower,
        isUsername: true,
        username,
        validationError: err || undefined,
      };
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(lower)) {
      return {
        authEmail: lower,
        isUsername: false,
        validationError: 'Địa chỉ email không hợp lệ.',
      };
    }
    return {
      authEmail: lower,
      isUsername: false,
    };
  }

  // Plain username without @
  const username = normalizeUsername(trimmed);
  const err = validateUsername(username);
  return {
    authEmail: `${username}@${SYNTHETIC_EMAIL_DOMAIN}`,
    isUsername: true,
    username,
    validationError: err || undefined,
  };
}

export function getUserAccountIdentifier(
  user?: { email?: string | null; displayName?: string | null } | null,
  profile?: Partial<UserProfile> | null
): string {
  const username =
    profile?.username ||
    extractUsernameFromEmail(profile?.email) ||
    extractUsernameFromEmail(user?.email);

  if (username) {
    return `@${username}`;
  }

  if (profile?.email && !isSyntheticAuthEmail(profile.email)) {
    return profile.email;
  }

  if (user?.email && !isSyntheticAuthEmail(user.email)) {
    return user.email;
  }

  return profile?.displayName || user?.displayName || 'Người dùng';
}

export function getUserDisplayTitle(
  user?: { email?: string | null; displayName?: string | null } | null,
  profile?: Partial<UserProfile> | null
): string {
  if (profile?.displayName?.trim()) return profile.displayName.trim();
  if (user?.displayName?.trim()) return user.displayName.trim();
  return getUserAccountIdentifier(user, profile);
}

export function getUserAvatarInitial(
  user?: { email?: string | null; displayName?: string | null } | null,
  profile?: Partial<UserProfile> | null
): string {
  const username =
    profile?.username ||
    extractUsernameFromEmail(profile?.email) ||
    extractUsernameFromEmail(user?.email);

  const source =
    profile?.displayName?.trim() ||
    user?.displayName?.trim() ||
    username ||
    (user?.email && !isSyntheticAuthEmail(user.email) ? user.email : '') ||
    'U';

  return source.charAt(0).toUpperCase();
}

export function mapFirebaseAuthError(err: any, isUsernameMode: boolean): string {
  const code = err?.code || '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return 'Tính năng đăng nhập bằng Username/Mật khẩu (Email/Password) chưa được bật trong Firebase Console. Quản trị viên cần bật Email/Password trong mục Authentication > Sign-in method.';
    case 'auth/email-already-in-use':
      return isUsernameMode
        ? 'Tên đăng nhập (username) này đã tồn tại. Vui lòng chọn tên khác hoặc chuyển sang Đăng nhập.'
        : 'Email này đã được đăng ký. Vui lòng chuyển sang Đăng nhập.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return isUsernameMode
        ? 'Tên đăng nhập hoặc mật khẩu chưa đúng. Vui lòng kiểm tra lại.'
        : 'Email hoặc mật khẩu chưa đúng. Vui lòng kiểm tra lại.';
    case 'auth/weak-password':
      return 'Mật khẩu quá yếu. Vui lòng sử dụng mật khẩu có ít nhất 6 ký tự.';
    case 'auth/invalid-email':
      return isUsernameMode
        ? 'Tên đăng nhập không hợp lệ. Chỉ dùng chữ không dấu (a-z), số (0-9) hoặc . _ -'
        : 'Địa chỉ email không đúng định dạng.';
    case 'auth/too-many-requests':
      return 'Bạn đã thử quá nhiều lần. Vui lòng đợi vài phút rồi thử lại.';
    case 'auth/network-request-failed':
      return 'Lỗi kết nối mạng. Vui lòng kiểm tra đường truyền và thử lại.';
    case 'auth/user-disabled':
      return 'Tài khoản này đã bị vô hiệu hóa.';
    default:
      return err?.message || 'Đã có lỗi xảy ra. Vui lòng thử lại.';
  }
}
