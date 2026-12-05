import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, Input } from '@/components/ui';
import { Page } from '@/components/layout/page';
import { postAuthVerifyEmail, postAuthVerifyEmailResend, type Error as ApiError } from '@/api';
import { returnToParam } from '@/lib/return-to';
import shared from './detail-pages.module.css';

export function VerifyEmailPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const rawReturnTo = searchParams.get('return_to');

  const [email, setEmail] = useState(searchParams.get('email') ?? '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const sendFailed = searchParams.get('sent') === '0';

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await postAuthVerifyEmail({ email, code });
      if (response.status === 204) {
        navigate(`/login?verified=1${returnToParam(rawReturnTo, '&')}`, { replace: true });
        return;
      }
      setError((response.data as ApiError).message);
    } catch {
      setError('网络异常，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const onResend = async () => {
    setResending(true);
    setError(null);
    setNotice(null);
    try {
      const response = await postAuthVerifyEmailResend({ email });
      if (response.status === 204) {
        setNotice('如果这个邮箱还没验证过，验证信已经发出。请检查收件箱与垃圾邮件。');
      } else {
        setError((response.data as ApiError).message);
      }
    } catch {
      setError('网络异常，请稍后再试');
    } finally {
      setResending(false);
    }
  };

  return (
    <Page title="验证邮箱">
      <p className={'mt-2 ' + shared.fieldHint}>
        我们给你的邮箱发了一个 6 位验证码。验证之后就能登录了。
      </p>

      <div className={'mt-6 ' + shared.authCard}>
        {sendFailed && (
          <p className={'mb-4 m-0 ' + shared.banner + ' ' + shared.bannerWarn} role="status">
            账号已经建好了，但验证信没发出去。点下面的「重新发送」再试一次。
          </p>
        )}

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
            验证码
            <Input
              fullWidth
              value={code}
              onChange={(e) => setCode(e.target.value)}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
            />
          </label>

          {error && (
            <p className={'m-0 ' + shared.fieldError} role="alert">
              {error}
            </p>
          )}
          {notice && (
            <p className={'m-0 ' + shared.banner + ' ' + shared.bannerSuccess} role="status">
              {notice}
            </p>
          )}

          <Button type="submit" primary disabled={busy}>
            {busy ? '验证中…' : '完成验证'}
          </Button>
        </form>

        <div className={'mt-6 flex items-center justify-between ' + shared.authFoot}>
          <Button
            type="button"
            inline
            onClick={() => void onResend()}
            disabled={resending || email === ''}
          >
            {resending ? '发送中…' : '重新发送验证码'}
          </Button>
          <Link to={`/login${returnToParam(rawReturnTo)}`} className={shared.textLink}>
            去登录
          </Link>
        </div>
      </div>
    </Page>
  );
}
