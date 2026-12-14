// Keys are top-level module names, as the runner's `missing` op reports them.
export const MODULE_PACKAGE: Record<string, string> = {
  sklearn: 'scikit-learn',
  cv2: 'opencv-python',
  PIL: 'pillow',
  yaml: 'pyyaml',
  bs4: 'beautifulsoup4',
  skimage: 'scikit-image',
  dateutil: 'python-dateutil',
  dotenv: 'python-dotenv',
  Crypto: 'pycryptodome',
  attr: 'attrs',
  jwt: 'PyJWT',
  serial: 'pyserial',
  usb: 'pyusb',
  OpenGL: 'PyOpenGL',
  google: 'protobuf',
  docx: 'python-docx',
  pptx: 'python-pptx',
  fitz: 'pymupdf',
  magic: 'python-magic',
  gi: 'PyGObject',
  wx: 'wxPython',
  sentencepiece: 'sentencepiece',
  tensorflow: 'tensorflow',
  torchvision: 'torchvision',
};

const PEP508 = /^([A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9._-]*[A-Za-z0-9])$/;

export function validPackageName(name: string): boolean {
  return PEP508.test(name);
}

export function packageFor(module: string): string | null {
  const pkg = Object.prototype.hasOwnProperty.call(MODULE_PACKAGE, module) ? MODULE_PACKAGE[module] : module;
  return validPackageName(pkg) ? pkg : null;
}

export const PRELUDE: { line: string; pkg: string; alias: string }[] = [
  { line: 'import torch', pkg: 'torch', alias: 'torch' },
  { line: 'import torch.nn as nn', pkg: 'torch', alias: 'nn' },
  { line: 'import torch.nn.functional as F', pkg: 'torch', alias: 'F' },
  { line: 'import numpy as np', pkg: 'numpy', alias: 'np' },
];
