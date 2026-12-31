export async function api(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the Crosswire server. Check that it is running.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Some error responses have no JSON body.
  }

  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (HTTP ${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}
