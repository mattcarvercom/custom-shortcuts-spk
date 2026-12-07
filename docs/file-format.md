# Shortcut file format

Export writes, and Import reads, a JSON file. Nothing stops you from writing one by hand or generating one with a script, for example to put fifty shortcuts on a NAS in one go. The format is described by a JSON Schema ([`schema/custom-shortcuts-v3.schema.json`](../schema/custom-shortcuts-v2.schema.json); older [v1](../schema/custom-shortcuts-v1.schema.json) files are still read).

## Minimal file

```json
{
  "format": "custom-shortcuts",
  "schemaVersion": 3,
  "shortcuts": [
    { "title": "Router", "url": "http://192.168.1.1/" },
    { "title": "Notes", "urlTemplate": "https://{host}:8443/", "audience": "everyone", "comment": "Shared notes" }
  ]
}
```

A shortcut has:

| Field | Required | Meaning |
|---|---|---|
| `title` | yes | 1 to 60 characters |
| `url` or `urlTemplate` | one of them | `http(s)` address, at most 2000 characters. `urlTemplate` may contain `{host}`, which Import replaces with the host name you type, so one file works on every NAS |
| `audience` | no | `admins` (default) or `everyone` |
| `comment` | no | up to 200 characters, shown only in the list |
| `hidden` | no | `true` keeps it out of the DSM menu without deleting it |
| `container` | no | name of the Docker container the shortcut was added from (letters, digits, `_`, `.`, `-`). Import > From Docker containers uses it to tell which containers already have a shortcut |
| `icons` | no | map of size (`16`, `24`, `32`, `48`, `64`, `72`, `256`) to a PNG `data:` URL. Without icons a colored letter tile is used |

At most 500 shortcuts per file.

## Producing a file

Export in the app, or write one in any language. This script turns a list of `name address` lines into a file:

```sh
awk 'BEGIN{printf "{\"format\":\"custom-shortcuts\",\"schemaVersion\":3,\"shortcuts\":["}
     {printf "%s{\"title\":\"%s\",\"url\":\"%s\"}", (NR>1?",":""), $1, $2}
     END{print "]}"}' list.txt > shortcuts.json
```

Then use **Import** and pick *Add*, *Update matching* or *Replace all*. The preview shows what would change before anything is written.

## Rules the schema cannot express

These are checked by the app (in your browser and again in the service), so a file that breaks them is rejected with a message:

- Text fields may not contain control, invisible or direction-changing characters, or `<` and `>`.
- Addresses must be plain `http` or `https` without embedded credentials or spaces.
- A file from a newer schema version than the package knows is refused.
- Shortcuts are matched on import by address: host name case, a default port, a trailing slash and a `#fragment` are ignored.
