import {ElOption} from 'element-plus';
// Element Plus 当前发布声明将运行时 prop 描述暴露为 prop 值类型；限定适配到实际使用的公开属性。
export default ElOption as unknown as new () => {
    $props: { value: string; label: string; disabled?: boolean };
};
