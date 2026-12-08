/* SPDX-License-Identifier: MPL-2.0 */
export interface HttpRequest {
  method: 'GET' | 'PUT' | 'POST';
  url: string;
  headers: Record<string,string>;
  body?: string;
}
export interface HttpResponse {
  status: number;
  /** Header names normalized to lowercase. */
  headers: Record<string,string>;
  body: string;
}
/** Native implementation must use TLS, disable redirects, enforce a response byte limit
 * and timeout, and never log authentication headers or response contents. */
export interface HttpTransport {
  request(request: HttpRequest): Promise<HttpResponse>;
}
export function httpFailure(provider: string, status: number): Error {
  return new Error(provider + ' returned HTTP ' + status);
}
