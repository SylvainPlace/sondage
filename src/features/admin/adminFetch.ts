function request(url: string, method?: string, body?: object) {
  if (!method || method === "GET") return fetch(url);
  const csrf = document.cookie
    .split("; ")
    .find((part) => part.startsWith("__Host-alumni_csrf="))
    ?.split("=")[1];
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json", "x-csrf-token": csrf ?? "" },
    body: JSON.stringify(body),
  });
}

export async function adminFetch(url: string, method = "GET", body?: object) {
  const response = await request(url, method, body);
  if (response.status === 401) window.location.replace("/");
  return response;
}
