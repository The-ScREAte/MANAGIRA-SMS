const { S3Client, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { safeUploadOptions } = require('../utils/uploadSafety');
const { Upload } = require('@aws-sdk/lib-storage');
const multer = require('multer');
const path = require('path');
const s3ObjectUrl = require('../utils/publicImageUrl').s3ObjectUrl;

// Initialize the S3 client
const s3 = new S3Client({
  region: process.env.AWS_REGION,
  // A storage call that never answers must not hold a request, a buffer and a socket for ever.
  requestHandler: { connectionTimeout: 5000, requestTimeout: 120000, throwOnRequestTimeout: true },
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
});

// Multer configuration for handling file uploads
const storage = multer.memoryStorage();
const upload = multer({ storage, ...safeUploadOptions({ maxMb: 15, maxFiles: 20 }) });

const uploadToS3 = async (file, customKey = null) => {
  const key = customKey || `images/logos/${Date.now()}_${file.originalname}`;
  const uploadParams = {
    Bucket: process.env.S3_BUCKET_NAME,
    Key: key,
    Body: file.buffer,
    ContentType: file.mimetype,
  };

  try {
    const upload = new Upload({
      client: s3,
      params: uploadParams,
    });

    const data = await upload.done();
    return s3ObjectUrl(key);
  } catch (error) {
    console.error('Error uploading to S3:', error);
    throw error;
  }
};

// Takes a key or a stored address (utils/storedFiles.js reads either); anything that isn't one of
// Managira's stored files is left alone.
const deleteFromS3 = async (key) => {
  const objectKey = require('../utils/storedFiles').keyOf(key);
  if (!objectKey) return;
  const deleteParams = {
    Bucket: process.env.S3_BUCKET_NAME,
    Key: objectKey,
  };

  try {
    const command = new DeleteObjectCommand(deleteParams);
    await s3.send(command);
  } catch (error) {
    console.error('Error deleting from S3:', error);
    throw error;
  }
};

module.exports = {
  upload,
  uploadToS3,
  deleteFromS3,
};
