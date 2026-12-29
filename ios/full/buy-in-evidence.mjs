import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 公开输入只允许一份 RSA 接收者证书，不接受任何私钥。 */
function recipientCertificate(encoded) {
  const pem = Buffer.from(encoded, 'base64');
  if (pem.toString('base64') !== encoded || !/^-----BEGIN CERTIFICATE-----\r?\n[\w+/=\r\n]+\r?\n-----END CERTIFICATE-----(?:\r?\n)?$/.test(pem.toString('utf8'))) {
    throw new Error('必须提供单行 Base64 编码的唯一公开 PEM 证书。');
  }
  const certificate = new X509Certificate(pem);
  const key = certificate.publicKey;
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('录屏接收者必须提供至少 2048 位的 RSA 公钥证书。');
  }
  return certificate.toString();
}

/** 使用 OpenSSL 3 的认证加密 CMS；原始视频从内存传入，既不落盘也不进入报告。 */
export function encryptBuyInEvidence(video, metadata, env) {
  const certificate = recipientCertificate(env.IOS_BUY_IN_EVIDENCE_RECIPIENT ?? '');
  const directory = mkdtempSync(join(env.RUNNER_TEMP, 'clrn-buy-in-recipient-'));
  const recipient = join(directory, 'recipient.pem');
  const documents = [[video, env.IOS_BUY_IN_ENCRYPTED_RECORDING], [metadata, env.IOS_BUY_IN_ENCRYPTED_METADATA]];
  try {
    writeFileSync(recipient, certificate, { mode: 0o600 });
    for (const [bytes, output] of documents) {
      execFileSync(env.IOS_BUY_IN_OPENSSL, [
        'cms', '-encrypt', '-binary', '-aes-256-gcm', '-outform', 'DER', '-out', output,
        '-recip', recipient, '-keyopt', 'rsa_padding_mode:oaep',
        '-keyopt', 'rsa_oaep_md:sha256', '-keyopt', 'rsa_mgf1_md:sha256',
      ], { input: bytes, stdio: ['pipe', 'ignore', 'ignore'], timeout: 60_000 });
      chmodSync(output, 0o600);
    }
  } catch {
    for (const [, output] of documents) rmSync(output, { force: true });
    throw new Error('使用接收者公钥加密定向录屏失败。');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
