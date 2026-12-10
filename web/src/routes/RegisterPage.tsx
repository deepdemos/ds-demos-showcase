import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, Input } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { postAuthRegister, type Error as ApiError } from '@/api';
import { PASSWORD_MIN, passwordLengthError } from '@/lib/password';
import { returnToParam } from '@/lib/return-to';
import shared from './detail-pages.module.css';

const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;

export function RegisterPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawReturnTo = searchParams.get('return_to');

  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const usernameError =
    username !== '' && !USERNAME_RE.test(username)
      ? '用户名需 3–20 位，只能用字母、数字、下划线和连字符'
      : undefined;
  const passwordError = passwordLengthError(password);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (usernameError || passwordError) return;
    setBusy(true);
    setError(null);
    try {
      const response = await postAuthRegister({
        email,
        username,
        displayName: displayName === '' ? username : displayName,
        password,
      });
      if (response.status === 201) {
        const query = response.data.verificationSent ? '' : '&sent=0';
        navigate(
          `/verify-email?email=${encodeURIComponent(response.data.email)}${query}${returnToParam(rawReturnTo, '&')}`,
          { replace: true },
        );
        return;
      }
      setError((response.data as ApiError).message);
    } catch {
      setError('网络异常，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="注册">
      <p className={'mt-2 ' + shared.fieldHint}>
        注册后需要先验证邮箱，验证完才能登录。投稿内容需要经过审核才会公开。
      </p>

      <div className={'mt-6 ' + shared.authCard}>
        <form className="flex flex-col gap-4" onSubmit={onSubmit}>
          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            邮箱
            <Input
              fullWidth
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
          </label>

          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            用户名
            <Input
              fullWidth
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              error={usernameError}
              autoComplete="username"
              required
            />
          </label>

          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            显示名（可留空，默认用用户名）
            <Input fullWidth value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </label>

          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            密码（至少 {PASSWORD_MIN} 位）
            <Input
              fullWidth
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={passwordError}
              autoComplete="new-password"
              required
            />
          </label>

          {error && (
            <p className={'m-0 ' + shared.fieldError} role="alert">
              {error}
            </p>
          )}

          <Button type="submit" primary disabled={busy}>
            {busy ? '注册中…' : '注册'}
          </Button>
        </form>

        <div className={'mt-6 ' + shared.authFoot}>
          <p className="m-0">
            已有账号？{' '}
            <Link to={`/login${returnToParam(rawReturnTo)}`} className={shared.textLink}>
              登录
            </Link>
          </p>
        </div>
      </div>
    </Page>
  );
}
