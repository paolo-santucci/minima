/* SPDX-License-Identifier: MPL-2.0 */

//! Desktop callback transport: a `127.0.0.1:53682` loopback listener.
//!
//! The listener is bound before the browser opens, so an occupied port is
//! reported without sending the user to authorize anything. It serves one
//! connection and answers it with a constant page.

use super::core::{parse_callback, PendingFlow};
use super::{BeginError, CallbackChannel, CallbackSource, Granted, Stop, WaitBound, WAIT_POLL};
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::thread;
use std::time::Duration;

/// Fixed desktop callback address. The listener binds this exact endpoint so
/// the redirect constant in [`super::core`] and the server cannot drift apart.
pub(crate) const LOOPBACK_ADDR: &str = "127.0.0.1:53682";

/// Upper bound for one accepted callback request line, CRLF excluded.
const MAX_REQUEST_LINE: usize = 8 * 1024;

const ACCEPTED_BODY: &str = "Authorization received. You can close this tab.";
const REJECTED_BODY: &str = "The authorization callback was rejected.";

/// Desktop callback channel: a listener on the fixed [`LOOPBACK_ADDR`].
#[derive(Default)]
pub(crate) struct Loopback;

impl CallbackChannel for Loopback {
    type Source = LoopbackListener;

    fn open(&self) -> Result<Self::Source, BeginError> {
        let listener = TcpListener::bind(LOOPBACK_ADDR).map_err(|_| BeginError::PortUnavailable)?;
        listener
            .set_nonblocking(true)
            .map_err(|_| BeginError::PortUnavailable)?;
        Ok(LoopbackListener(listener))
    }
}

/// The bound listener of one flow.
///
/// It answers exactly one connection. A second one is never parsed, and a
/// rejected callback ends the flow.
pub(crate) struct LoopbackListener(TcpListener);

impl CallbackSource for LoopbackListener {
    fn receive(&mut self, flow: &mut PendingFlow, bound: &WaitBound) -> Result<Granted, Stop> {
        let mut stream = self.accept_one(bound)?;
        stream.set_nonblocking(true).map_err(|_| Stop::Denied)?;
        let target = read_request_line(&mut stream, bound)?;
        let granted = parse_callback(&target, false).ok().and_then(|callback| {
            Some(Granted {
                verifier: flow.consume(callback.state())?,
                code: callback.code().to_owned(),
            })
        });
        match granted {
            Some(granted) => {
                respond(&mut stream, "200 OK", ACCEPTED_BODY);
                Ok(granted)
            }
            None => {
                respond(&mut stream, "400 Bad Request", REJECTED_BODY);
                Err(Stop::Denied)
            }
        }
    }
}

impl LoopbackListener {
    /// Accept exactly one connection, honouring cancel and the deadline.
    fn accept_one(&self, bound: &WaitBound) -> Result<TcpStream, Stop> {
        loop {
            bound.check()?;
            match self.0.accept() {
                Ok((stream, _)) => return Ok(stream),
                Err(error) if error.kind() == ErrorKind::WouldBlock => thread::sleep(WAIT_POLL),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                Err(_) => return Err(Stop::Denied),
            }
        }
    }
}

/// Read at most one request line, bounded by [`MAX_REQUEST_LINE`].
///
/// The stream is non-blocking and every iteration re-checks cancel and the
/// deadline, so a silent or slow client cannot pin the flow past the bound.
fn read_request_line(stream: &mut TcpStream, bound: &WaitBound) -> Result<String, Stop> {
    let mut line = Vec::with_capacity(256);
    let mut chunk = [0u8; 1024];
    loop {
        bound.check()?;
        match stream.read(&mut chunk) {
            Ok(0) => return Err(Stop::Denied),
            Ok(read) => {
                if let Some(end) = chunk[..read].iter().position(|byte| *byte == b'\n') {
                    line.extend_from_slice(&chunk[..end]);
                    return finish_request_line(line);
                }
                line.extend_from_slice(&chunk[..read]);
                if line.len() > MAX_REQUEST_LINE {
                    return Err(Stop::Denied);
                }
            }
            Err(error) if error.kind() == ErrorKind::WouldBlock => thread::sleep(WAIT_POLL),
            Err(error) if error.kind() == ErrorKind::Interrupted => {}
            Err(_) => return Err(Stop::Denied),
        }
    }
}

/// Accept only a well-formed `GET <target> HTTP/x` request line.
fn finish_request_line(mut line: Vec<u8>) -> Result<String, Stop> {
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    if line.len() > MAX_REQUEST_LINE {
        return Err(Stop::Denied);
    }
    let line = String::from_utf8(line).map_err(|_| Stop::Denied)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().ok_or(Stop::Denied)?;
    let target = parts.next().ok_or(Stop::Denied)?;
    if method != "GET" || !target.starts_with('/') || parts.next().is_none() {
        return Err(Stop::Denied);
    }
    Ok(target.to_string())
}

/// Write one small, constant response and close the connection.
///
/// Errors are ignored: the browser may have closed first and the outcome must
/// not depend on it. The bodies are native constants and never echo a callback
/// value, code or verifier.
fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}
