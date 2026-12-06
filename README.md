# Managira - School Management System

A comprehensive, all-in-one school management platform that streamlines student enrollment, academic records, reporting, and administrative tools.

## Project Overview

**Live URL**: https://www.managira.com

Managira helps schools manage:
- Student enrolment and records
- Class management and assessments
- Terminal reports and transcripts
- Guardian portal and communications
- Fee collection and Paystack integration
- Public school website and dashboard

## Technology Stack

- **Runtime**: Node.js + Express
- **Database**: PostgreSQL
- **Views**: EJS templating
- **Authentication**: Passport.js (session-based)
- **File Storage**: AWS S3
- **Payments**: Paystack
- **Email**: Nodemailer with queue processor
- **Build Tools**: Vite + TypeScript (frontend assets)

## Getting Started

### Prerequisites

- Node.js >= 18
- PostgreSQL database
- npm or bun

### Installation

```sh
# Clone the repository
git clone <YOUR_GIT_URL>

# Navigate to the project directory
cd managira-sms

# Install dependencies
npm install

# Configure environment variables
cp .env.example .env
# Fill in your DATABASE_URL, SESSION_SECRET, PAYSTACK keys, AWS keys, etc.

# Start the development server
npm run dev
```

## Environment Variables

Key variables required in .env:
- DATABASE_URL  PostgreSQL connection string
- SESSION_SECRET  Express session secret
- BASE_URL_PRODUCTION  Public HTTPS app URL used in production
- PAYSTACK_SECRET_KEY  Paystack secret key
- AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / S3_BUCKET  AWS S3 credentials
- EMAIL_USER / EMAIL_PASS  SMTP credentials
- SETTINGS_ENCRYPTION_KEY  32-byte key used to encrypt saved integration credentials; generate once with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` (see docs/SETTINGS_ENCRYPTION_KEY.md) and keep the same value in the server environment
- META_APP_ID  Meta app ID for WhatsApp Embedded Signup
- META_APP_SECRET  Meta app secret for exchanging the Embedded Signup code
- WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID  Meta Embedded Signup configuration ID
- META_GRAPH_API_VERSION  Optional Meta Graph API version override; defaults to v21.0

## Deployment

The app is deployed as a standard Node.js server. Ensure all environment variables are set on your hosting provider and run:

```sh
npm start
```

Keep `SETTINGS_ENCRYPTION_KEY` stable across deploys. Changing it makes previously stored integration credentials unreadable; never commit the key or replace it casually.
