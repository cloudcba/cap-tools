# Third-party notices

The root MIT license applies to original Cap Tools source. It does not replace
or modify the licenses of third-party code or packaged dependencies.

- The commerce dashboard includes Apache ECharts (Apache-2.0). Its license
  and NOTICE are in `examples/commerce-dashboard/vendor/`.
- The spreadsheet reader bundled in that dashboard incorporates fflate,
  read-excel-file and saxen. Their MIT notices are retained in the same directory.
- The product art example bundles a jpeg-js decoder. Its BSD-3-Clause notice
  is in `examples/product-art-studio/vendor/jpeg-js-LICENSE`.
- The Excel cleaner includes openpyxl 3.1.5 and et_xmlfile 2.0.0 wheels.
  Their license and attribution files are retained inside the original wheels,
  with copies included in `third-party/excel-cleaner/`.
- Dependencies installed from the package lockfile keep their own upstream
  licenses. See the respective package notices; no installed dependencies or
  build artifacts are part of this source distribution.
