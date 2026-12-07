# AOICON 2026 KOLKATA - Digital Badge System

A Next.js application with NextAuth for managing digital badges for AOICON 2026 KOLKATA event participants.

## Features

- OTP-based authentication via Email (ZeptoMail) and SMS (SMS Gateway Hub)
- Digital badge generation with QR code
- Download and share badge functionality
- MongoDB integration for user data
- Secure session management with NextAuth

## Setup Instructions

### 1. Environment Variables

Copy the `.env.local` file and fill in the following credentials:

```env
MONGODB_URI=your_mongodb_connection_string
MONGODB_DB=aoiconreg

NEXTAUTH_URL=http://localhost:3000
NEXTAUTH_SECRET=your-secret-key-change-this-in-production

# SMS Gateway Hub (https://www.smsgatewayhub.com)
SMS_GATEWAY_API_KEY=your_sms_gateway_api_key
SMS_GATEWAY_USER_ID=your_user_id
SMS_GATEWAY_PASSWORD=your_password

# ZeptoMail (https://zeptomail.zoho.in/)
ZEPTOMAIL_API_KEY=your_zeptomail_api_key
ZEPTOMAIL_FROM_EMAIL=noreply@registrationteam.in
ZEPTOMAIL_FROM_NAME=AOICON 2026 Registration Team
```

### 2. API Keys Required

#### SMS Gateway Hub
1. Login to https://www.smsgatewayhub.com/Account/Login
2. Navigate to API section
3. Get your API Key, User ID, and Password
4. Add them to `.env.local`

#### ZeptoMail
1. Login to https://zeptomail.zoho.in/
2. Go to Settings > SMTP & API Info
3. Generate API key
4. Add it to `.env.local`

### 3. MongoDB Collection Name

The application expects a collection named `users` in your MongoDB database with the following structure:

```json
{
  "_id": ObjectId,
  "Full Name": "Dr John Doe",
  "Email ID": "john@example.com",
  "Registration Number": "AOI26-0001",
  "Mobile": 1234567890,
  "cert_url": "https://certificate.example.com/cert.pdf"
}
```

### 4. Generate NextAuth Secret

Run this command to generate a secure secret:

```bash
openssl rand -base64 32
```

Add the output to `NEXTAUTH_SECRET` in `.env.local`

### 5. Install Dependencies

```bash
npm install
```

### 6. Run Development Server

```bash
npm run dev
```

Visit http://localhost:3000

## NSICON 2026 invitations

The home page form creates a unique entry QR code and personalizes the selected JPEG invitation templates from `public/`. It emails the selected personalized pages together as one PDF attachment and sends one JPEG media message per selected event through AiSensy. Each submission is stored in the `nsicon_invitations` MongoDB collection using the configured `MONGODB_URI`; scanning the QR opens `/scan`, which looks up the entry code and shows the invitee's name and registered events. Email, WhatsApp number, and QR code have unique indexes. If a contact is already registered, the form can look up the saved invitation by email, WhatsApp number, or full name and resend its flyers with the original name and QR code.

Email uses the existing ZeptoMail settings. If `ZEPTO_TEMPLATE_KEY` is set, the app uses the `/email/template` API and includes these merge fields:

| ZeptoMail merge key | Value passed |
| --- | --- |
| `name` | Invitee's full name |
| `events` | Comma-separated names of the selected events |
| `qr_code` | The unique entry code printed in the flyer QR |

Use those keys in the ZeptoMail template as `{{name}}`, `{{events}}`, and `{{qr_code}}`. The selected personalized PDF is also attached to the email. Without a template key, the app sends its built-in email body.

```env
ZEPTO_URL=https://api.zeptomail.com/v1.1/email
ZEPTO_TOKEN=your_zeptomail_send_token
ZEPTO_FROM=verified-sender@example.com
```

WhatsApp requires an AiSensy API key and a live API campaign. Set the API URL and campaign name to the values for your AiSensy project:

```env
AISENSY_API_URL=https://backend.aisensy.com/campaign/t1/api/v2
AISENSY_API_KEY=your_aisensy_api_campaign_key
AISENSY_CAMPAIGN_NAME=your_live_campaign_name
AISENSY_DIAGNOSTIC_TOKEN=generate_a_long_random_secret
AISENSY_BULK_SEND_TOKEN=generate_a_separate_long_random_secret
```

The app sends four body parameters matching the supplied template, in this order:

```text
1. Invitee's full name
2. NSICON 2026
3. Selected event name (Banquet, Gala Dinner, or Inaugural Dinner)
4. NSICON 2026
```

The template text is: `Dear {{1}}, Greetings from {{2}}, Please see your {{3}} attached. Thanks {{4}} Registration Team.` The attached JPEG is personalized with the invitee's name and a QR code that opens the registration scan page. The app sends JPEG media, matching the successful image-based AiSensy request.

The campaign must accept image media. The app uses `NEXTAUTH_URL` (or the request host) for a short-lived encrypted link to `/api/invitation-image`, so AiSensy can fetch each personalized JPEG. Set `NEXTAUTH_URL` to the public HTTPS origin of the deployed app.

### One-recipient WhatsApp diagnostic

Set a long random `AISENSY_DIAGNOSTIC_TOKEN` in Vercel before using the protected diagnostic route. The route sends exactly one WhatsApp message for one event on one existing registration; it never sends email or loops through other selected events. Use a test registration and send one request:

```http
POST /api/admin/aisensy-diagnostic
Authorization: Bearer <AISENSY_DIAGNOSTIC_TOKEN>
Content-Type: application/json

{"registrationId":"<MongoDB registration ObjectId>","event":"banquet"}
```

Allowed event values are `banquet`, `gala`, and `inaugural`. The route requires the event to be selected on that registration. Provider diagnostics are written to server logs with the destination masked and sensitive values removed from the response body. Never place the diagnostic token or AiSensy API key in browser code or query strings.

### Protected WhatsApp bulk send

The protected `POST /api/admin/whatsapp-bulk` endpoint sends WhatsApp invitations only; it does not call ZeptoMail. It tests one eligible registration first and continues only after AiSensy accepts that registration's selected event messages. It skips invalid Indian phone values and active delivery jobs. Each bulk run has a versioned ID and per-registration states in `nsicon_whatsapp_bulk_deliveries` to prevent duplicate sends within that run. Check progress with `GET /api/admin/whatsapp-bulk` using the same bearer token. Configure `AISENSY_BULK_SEND_TOKEN` in the deployment environment before using this endpoint.

## How It Works

1. **Login**: User enters their registered email or mobile number
2. **OTP**: System sends 6-digit OTP via email (ZeptoMail) or SMS (SMS Gateway Hub)
3. **Verify**: User enters OTP to verify their identity
4. **Badge**: Upon successful verification, user sees their digital badge with:
   - Full Name
   - Registration Number
   - QR Code (containing registration number)
5. **Actions**: User can download or share their badge

## MongoDB Collection Setup

If you need to update the collection name, modify the queries in:
- `/app/api/auth/send-otp/route.ts`
- `/app/api/auth/verify-otp/route.ts`

Current collection name: `users`

## Production Deployment

1. Update `NEXTAUTH_URL` to your production domain
2. Generate a new `NEXTAUTH_SECRET` for production
3. Ensure all API keys are properly set
4. Deploy to your hosting platform (Vercel, Netlify, etc.)

## Tech Stack

- Next.js 13 (App Router)
- NextAuth.js for authentication
- MongoDB for database
- TailwindCSS for styling
- shadcn/ui for components
- QRCode for QR code generation
- html2canvas for badge export
- ZeptoMail for email
- SMS Gateway Hub for SMS

## Support

For issues or questions, contact the registration team.
