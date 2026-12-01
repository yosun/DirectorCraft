// CloudFront Function (cloudfront-js-2.0, viewer request) for the default behaviour.
// A client-side route has no file extension in its last path segment ("/", "/aws", "/crew/", "/aws/fixture"), so it
// is answered with the application shell. Requests for files ("/assets/index-abc.js", "/favicon.ico") pass through
// unchanged, so a missing file still returns 404 instead of HTML.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var last = uri.substring(uri.lastIndexOf('/') + 1);
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
