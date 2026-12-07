---
'@moonshot-ai/core': patch
---

Run each LLM request attempt on its own abort signal that follows the caller's signal and detaches when the attempt ends, so finished requests no longer leave abort listeners on the caller's signal. Before this, every streamed Google GenAI request kept its response stream and request parameters in memory until the session ended, and every OpenAI and Anthropic request kept a small SDK listener.
