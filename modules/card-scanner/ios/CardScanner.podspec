Pod::Spec.new do |s|
  s.name           = 'CardScanner'
  s.version        = '1.0.0'
  s.summary        = 'Native card camera + OCR scanner (AVFoundation + Vision).'
  s.description    = 'Local Expo module: live camera preview and on-device OCR for Cardistry cards.'
  s.author         = 'Cardistry'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.license        = 'MIT'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
  s.exclude_files = '*.podspec'
end
