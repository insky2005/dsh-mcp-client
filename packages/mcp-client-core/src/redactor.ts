/** Remembers resolved secrets and removes them from diagnostics. */
export class SecretRedactor {
  private readonly secrets = new Set<string>()

  remember(value: string | undefined): string | undefined {
    if (value !== undefined && value !== '') {
      this.secrets.add(value)
      this.secrets.add(encodeURIComponent(value))
    }
    return value
  }

  redact(text: string): string {
    let out = text
    for (const secret of [...this.secrets].sort((a, b) => b.length - a.length)) {
      if (secret !== '') out = out.split(secret).join('[redacted]')
    }
    return out
  }
}
