# Photao bot

Photo finding for the private Robotao room. Mention `@Photao` with a
request ("show me a beach sunset", "something cold and cozy") and it
replies with matching photos from the contextao archive.

Like Baotao, Photao is a thin client to agentao's OpenAI-compatible
API on this machine. The model is the Chatao database Model when
set; an empty Model uses `PHOTAO_OPENAI_MODEL`. Catalog `model:`
seeds `photo` on first create. The photo model retrieves over
`contextao/photos/descriptions/` and returns structured JSON
candidates. Photao root-checks every returned path against
`PHOTAO_ROOT`, attaches the mirrored preview from the sibling
`thumbnails/` tree, and only names the original inline. Originals
are never uploaded: they can be several MB each and chatao
attachments upload as-is, with no compression. A photo with no
thumbnail yet is reported plainly instead of uploading the original.

Launch is catalog-derived like the other special bots: catalog
runtime `photao`, started by `scripts/start-desk-impl.sh`, which sets
the agentao endpoint and `PHOTAO_*` env (see repo-root
`.env.example`). Agentao must be running on the same machine with a
`photo` model; when it is not, Photao says so instead of guessing.
