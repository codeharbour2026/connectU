# connectU

A student collaboration workspace for group assignments. connectU is part of the SchoolSphere ecosystem.

## v1 features

- Email/password accounts through Supabase Auth
- Create assignment groups
- Generate single-use invitation keys that expire after 48 hours
- Join a group using an invitation key
- Real-time group messaging
- PostgreSQL Row Level Security (RLS)

## Project structure

```text
connectU/
├── index.html
├── css/
│   └── styles.css
├── js/
│   ├── config.js
│   └── app.js
└── supabase/
    └── schema.sql
```

## Setup

1. Open your Supabase project and go to **SQL Editor**.
2. Run the complete contents of `supabase/schema.sql`.
3. Open **Project Settings → API** (or the API Keys page) and copy the Project URL and publishable key.
4. Put those values into `js/config.js`. The publishable key is safe for browser use when RLS is enabled. Never put a service-role or secret key in frontend code.
5. In Supabase Authentication settings, configure your site's URL and email confirmation settings.
6. Serve the project using a local web server or deploy it to a static host.

## Invitation rules

- Invitation codes are generated with cryptographically secure random bytes.
- The database stores only a SHA-256 hash of each code.
- Each code expires 48 hours after creation.
- Each code can be redeemed once.
- Redemption is performed by a database function using a row lock, so simultaneous attempts cannot both succeed.

## Security notes

- All public tables have RLS enabled.
- Group content is visible only to group members.
- Only a group owner can generate invitations.
- Only authenticated members can read and send group messages.
- Never expose a Supabase service-role or secret key in browser JavaScript.

## Encryption roadmap

The first version uses HTTPS for transport and Supabase's managed security controls. Message bodies are currently stored as ordinary text in the database. Do not describe this as end-to-end encrypted.

The proposed Infinite Caesar cipher is not suitable as security encryption. It can be explored later as a learning/encoding experiment, but private messages should use a reviewed authenticated-encryption design (for example, Web Crypto AES-GCM with a proper key-sharing protocol) if end-to-end encryption is added.

## Current limitations

This is the first functional foundation. It does not yet include shared document editing, file uploads, message editing/deletion, push notifications, teacher/admin controls, or end-to-end encryption.
