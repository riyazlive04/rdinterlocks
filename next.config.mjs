/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ["pdfkit"],
  // Task attachments (4 MB, lib/task-attachments.ts) go through a Server
  // Action; the 1 MB default rejected every phone photo. Multipart overhead
  // needs a little headroom; Vercel's own cap is 4.5 MB.
  experimental: { serverActions: { bodySizeLimit: "4.4mb" } },
};

export default nextConfig;
