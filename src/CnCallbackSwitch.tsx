import { alternateCnCallback } from './appCallback';

type Props = {
  id: string;
  checked: boolean;
  callbackUrl: string;
  onChange: (checked: boolean) => void;
  name?: string;
};

export function CnCallbackSwitch({ id, checked, callbackUrl, onChange, name }: Props) {
  const alternate = alternateCnCallback(callbackUrl);
  return <>
    <label htmlFor={id} className="settings-row">
      <span className="settings-row-copy">
        <span className="settings-row-title">Allow matching alternate callback</span>
        <span className="settings-row-hint">{alternate ? 'Allow the same callback path on the configured alternate host.' : 'Use a compatible HTTPS callback without a query or fragment to enable this.'}</span>
      </span>
      <input id={id} name={name} type="checkbox" role="switch" checked={checked} disabled={!alternate && !checked}
        onChange={(event) => onChange(event.target.checked)} />
    </label>
  </>;
}
