const path = require("node:path");

function getSampleEbookConfig(environment = process.env) {
  const fileName = environment.EBOOK_SAMPLE_FILE || "aaheli-sample-ebook.pdf";
  if (path.basename(fileName) !== fileName || fileName.includes("/") || fileName.includes("\\") ||
      !/\.pdf$/i.test(fileName)) {
    throw new Error("EBOOK_SAMPLE_FILE must be a PDF filename inside the private eBook folder.");
  }

  return {
    id: environment.EBOOK_SAMPLE_ID || "aaheli-sample-ebook",
    bookId: null,
    title: {
      en: environment.EBOOK_SAMPLE_TITLE_EN || "Aaheli Sample eBook",
      bn: environment.EBOOK_SAMPLE_TITLE_BN || "আহেলি নমুনা ই-বই"
    },
    author: {
      en: environment.EBOOK_SAMPLE_AUTHOR_EN || "Aaheli Publishers",
      bn: environment.EBOOK_SAMPLE_AUTHOR_BN || "আহেলি পাবলিশার্স"
    },
    coverImage: environment.EBOOK_SAMPLE_COVER_IMAGE || "",
    fileName,
    purchased: false
  };
}

module.exports = { getSampleEbookConfig };
