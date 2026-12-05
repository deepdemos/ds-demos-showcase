import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, Input } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { postAuthPasswordReset, postAuthPasswordResetCode, type Error as ApiError } from '@/api';
import { PASSWORD_MIN, passwordLengthError } from '@/lib/password';
import { returnToParam } from '@/lib/return-to';
import shared from './detail-pages.module.css';

export function PasswordResetPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawReturnTo = searchParams.get('return_to');

  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');

  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const requestCode = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await postAuthPasswordResetCode({ email });
      if (response.status === 204) {
        setCodeSent(true);
        setNotice('如果这个邮箱注册过，验证码已经发出（5 分钟内有效）。');
        return;
      }
      setError((response.data as ApiError).message);
    } catch {
      setError('网络异常，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const lengthError = passwordLengthError(password);
    if (lengthError) {
      setError(lengthError);
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      const response = await postAuthPasswordReset({ email, code, newPassword: password });
      if (response.status === 204) {
        navigate(`/login?reset=1${returnToParam(rawReturnTo, '&')}`, { replace: true });
        return;
      }
      const body = response.data as ApiError;
      setError(body.message);
    } catch {
      setError('网络异常，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="找回密码">
      <p className={'mt-2 ' + shared.fieldHint}>
        用主邮箱收一个验证码，重设之后该账号此前登录的所有设备都会退出。
      </p>

      <div className={'mt-6 ' + shared.authCard}>
        <form className="space-y-4" onSubmit={onSubmit}>
          <div className="space-y-2.5">
            <Input
              fullWidth
              label="邮箱"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
            <Button
              type="button"
              block
              onClick={() => void requestCode()}
              disabled={busy || email === ''}
            >
              获取验证码
            </Button>
          </div>

          {codeSent ? (
            <>
              <Input
                fullWidth
                label="验证码"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                required
              />
              <Input
                fullWidth
                label={`新密码（至少 ${PASSWORD_MIN} 位）`}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
              <Input
                fullWidth
                label="再输一次新密码"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                required
              />
            </>
          ) : null}

          {notice ? (
            <p className={'m-0 ' + shared.banner + ' ' + shared.bannerInfo} role="status">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p className={'m-0 ' + shared.fieldError} role="alert">
              {error}
            </p>
          ) : null}

          <div className="mt-6 space-y-3">
            <Button type="submit" primary block disabled={busy || !codeSent}>
              {busy ? '处理中…' : '重设密码'}
            </Button>
            <div className={'text-center ' + shared.authFoot}>
              <Link to={`/login${returnToParam(rawReturnTo)}`} className={shared.textLink}>
                想起来了，去登录
              </Link>
            </div>
          </div>
        </form>
      </div>
    </Page>
  );
}
