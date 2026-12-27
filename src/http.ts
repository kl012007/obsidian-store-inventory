import { requestUrl, RequestUrlParam, RequestUrlResponse } from "obsidian";
import { t } from "./words";

/** requestUrl instead of fetch: it isn't blocked by CORS and works the same on phones. */
export async function request(param: RequestUrlParam, timeout = 12_000): Promise<RequestUrlResponse> {
  let timer = 0;
  const late = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(t("No answer in time"))), timeout);
  });
  try {
    return await Promise.race([requestUrl({ ...param, throw: false }), late]);
  } finally {
    window.clearTimeout(timer);
  }
}

/** An error that a source answered with. */
export class HttpError extends Error {
  constructor(readonly status: number) {
    super(status === 429 ? t("Too many requests, try again later") : status === 401 || status === 403 ? t`Access refused (${status})` : t`Error ${status}`);
  }
}

export async function getText(param: RequestUrlParam): Promise<string> {
  const res = await request(param);
  if (res.status >= 400) throw new HttpError(res.status);
  return res.text;
}

export async function getJson<T>(param: RequestUrlParam): Promise<T> {
  const text = await getText(param);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(t("Unexpected answer"));
  }
}
