# Host-specific sites

Caddy loads every `*.caddy` file in this folder (see `deploy/Caddyfile`). Files here describe one host and are not
committed. The usual one is a previous address, so apps installed before a move keep working while browsers are sent
to the current address in `DOMAIN`:

```caddyfile
old.example.org {
	import previous_address
}
```

Save it as `previous-address.caddy`, point the old name at the same server, and run `docker compose up -d caddy`.
