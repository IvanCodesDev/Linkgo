import assert from 'node:assert/strict'
import test from 'node:test'
import {centered,ratios,rectangle,outputSize,moveCrop,validCrop,coverPresets,defaultCrop,presetSize,ratioChoices} from '../studio/src/coverGeometry.ts'

test('cover presets / exact output follows the platform unless the user switches ratios',()=>{
  for(const [id,preset] of Object.entries(coverPresets)){
    const crop=defaultCrop(id)
    assert.ok(ratioChoices(id,crop.ratio).includes(crop.ratio))
    if(!preset){
      assert.deepEqual(crop,centered())
      assert.equal(presetSize(id,crop),undefined)
      continue
    }
    const {width,height,ratio}=preset
    assert.deepEqual(crop,centered(ratio))
    assert.ok(Math.abs(width/height-ratios[ratio])<.001)
    assert.deepEqual(presetSize(id,{...crop,zoom:2}),{width,height})
    assert.equal(presetSize(id,centered('原比例')),undefined)
    assert.equal(presetSize(id,centered('1:1')),undefined)
  }
})

test('cover geometry / center, clamp at all edges and never upscale a small original',()=>{
  for(const [width,height] of [[24,20],[3840,2160],[2100,4032],[1901,917],[128,120]]){
    const size={width,height}
    for(const [ratio,fixed] of Object.entries(ratios)){
      for(const zoom of [1,1.23,3]){
        const crop={...centered(ratio),zoom}
        const rect=rectangle(size,crop)
        assert.ok(Math.abs(rect.width/rect.height-(fixed||width/height))<1e-9)
        assert.ok(Math.abs(rect.left+rect.width/2-width/2)<1e-9)
        assert.ok(Math.abs(rect.top+rect.height/2-height/2)<1e-9)
        const top=rectangle(size,moveCrop(size,crop,1000,1000))
        const bottom=rectangle(size,moveCrop(size,crop,-1000,-1000))
        assert.ok(top.left<1e-8&&top.top<1e-8)
        assert.ok(Math.abs(bottom.left+bottom.width-width)<1e-8&&Math.abs(bottom.top+bottom.height-height)<1e-8)
        const out=outputSize(rect)
        assert.ok(out.width<=width&&out.height<=height&&Math.max(out.width,out.height)<=2048)
        assert.ok(Math.min(out.width,out.height)>0)
      }
    }
  }
})

test('cover geometry / only accept local originals and finite coordinates from library backups',()=>{
  const record={...centered('16:9'),original:'/_linkgo/files/image/'+'a'.repeat(64)}
  assert.ok(validCrop(record))
  for(const patch of [{x:NaN},{x:'0.2'},{y:1.1},{zoom:Infinity},{zoom:0},{ratio:'constructor'},
    {original:'https://images.example.org/secret'},{original:'/_linkgo/files/file/'+'a'.repeat(64)}]){
    assert.ok(!validCrop({...record,...patch}))
  }
})
