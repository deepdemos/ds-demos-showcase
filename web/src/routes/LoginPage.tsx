import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, Input } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { postAuthLogin, type Error as ApiError } from '@/api';
import { useAuth } from '@/features/auth/AuthContext';
import { readReturnTo, returnToLabel, returnToParam } from '@/lib/return-to';
import shared from './detail-pages.module.css';

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { setMe } = useAuth();

  const rawReturnTo = searchParams.get('return_to');
  const returnTo = readReturnTo(rawReturnTo);

  const verified = searchParams.get('verified') === '1';
  const reset = searchParams.get('reset') === '1';

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needVerify, setNeedVerify] = useState(false);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await postAuthLogin({
        identifier,
        password,
        emailCode: emailCode === '' ? undefined : emailCode,
      });
      if (response.status === 200) {
        setMe(response.data);
        navigate(returnTo, { replace: true });
        return;
      }
      const body = response.data as ApiError;
      if (body.code === 'verification_required') {
        setNeedCode(true);
        setError('尝试次数较多，请填写邮箱验证码');
        return;
      }
      if (body.code === 'email_not_verified') {
        setNeedVerify(true);
        setError(body.message);
        return;
      }
      setError(body.message);
    } catch {
      setError('网络异常，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="登录">
      <div className={'mt-6 ' + shared.authCard}>
        {(verified || reset) && (
          <p className={'mb-4 m-0 ' + shared.banner + ' ' + shared.bannerSuccess} role="status">
            {reset
              ? '密码已经重设，请用新密码登录。此前的登录设备都已退出。'
              : '邮箱验证完成，现在可以登录了。'}
          </p>
        )}

        {returnTo !== '/' && (
          <p className={'mb-4 m-0 ' + shared.fieldHint} role="status">
            登录后会回到{returnToLabel(returnTo)}。
          </p>
        )}

        <form className="flex flex-col gap-4" onSubmit={onSubmit}>
          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            邮箱或用户名
            <Input
              fullWidth
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              autoComplete="username"
              required
            />
          </label>

          <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
            密码
            <Input
              fullWidth
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </label>

          {needCode && (
            <label className={'flex flex-col gap-1.5 ' + shared.fieldLabel}>
              邮箱验证码
              <Input
                fullWidth
                value={emailCode}
                onChange={(e) => setEmailCode(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6 位数字"
              />
            </label>
          )}

          {error && (
            <p className={'m-0 ' + shared.fieldError} role="alert">
              {error}
            </p>
          )}
          {needVerify && (
            <Link
              to={`/verify-email?email=${encodeURIComponent(identifier)}${returnToParam(rawReturnTo, '&')}`}
              className={shared.textLink}
            >
              去验证邮箱
            </Link>
          )}

          <Button type="submit" primary disabled={busy}>
            {busy ? '登录中…' : '登录'}
          </Button>
        </form>

        <div className={'mt-6 flex flex-col gap-2 ' + shared.authFoot}>
          <p className="m-0">
            还没有账号？{' '}
            <Link to={`/register${returnToParam(rawReturnTo)}`} className={shared.textLink}>
              注册
            </Link>
          </p>
          <p className="m-0">
            <Link to={`/password-reset${returnToParam(rawReturnTo)}`} className={shared.textLink}>
              忘记密码
            </Link>
          </p>
        </div>
      </div>
    </Page>
  );
}
