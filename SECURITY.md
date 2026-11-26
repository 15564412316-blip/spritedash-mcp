# Security

Report suspected security issues privately to [support@spritedash.com](mailto:support@spritedash.com) with “SpriteDash MCP security” in the subject. Include the version or commit, affected tool, platform and a minimal sanitized reproduction. Keep credentials, paid service identifiers, private project files and customer data out of the report. Use a small synthetic fixture where possible.

The local server runs under your operating-system account. It can read the files you point it to and create files in selected output directories. Review paths in proposed tool calls and run it with the filesystem access you intend to grant. The local tools require no SpriteDash API key. Set a hosted credential only for a SpriteDash endpoint you intend to use, and store it in the client's environment or its credential store.
