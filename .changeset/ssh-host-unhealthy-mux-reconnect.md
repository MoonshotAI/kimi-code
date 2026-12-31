---
"@moonshot-ai/kap-server": patch
---

Recover SSH hosts stuck on a degraded multiplexed connection: when a proxied request times out or is cancelled, probe the tunnel and, if unhealthy, exit the shared SSH ControlMaster before reconnecting.
